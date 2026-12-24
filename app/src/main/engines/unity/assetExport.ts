// Unity model export (assets task): a small editor script Loomwork writes into its own `_assets` worktree (never the main
// checkout), run in batch mode with -executeMethod, then removed again. Same pattern as buildPlayer.ts.
// The script writes one GLB per model plus manifest.json into the output folder. See docs/asset-export.md.
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { findUnityEditor, DEFAULT_EDITOR_ROOTS, readEditorVersion } from "./editor";
import { AbortedError, defaultUnityGate, GateTimeoutError, type UnityGate } from "./gate";
import { CLOSED_BY_GREENLIGHT, DEFAULT_QUIT_GRACE_MS, exportTimeoutMessage, killImportWorkers, runGuarded, type ImportWorkerKiller } from "./guard";
import { isEditorOpen as realIsEditorOpen } from "./lock";
import { UNITY_ON_MAC_NOTE } from "@shared/wave16";
import { LEGACY_EDITOR_SCRIPTS, LOG_PREFIX, removeLeftoverScript } from "./leftovers";
import { lastErrorLines, parseCompileErrors } from "./parse";
import { defaultGitDirs, envWithPath, spawnProcess, type ProcessRunner, type UnityCommand } from "./run";

/** Where the export script goes, relative to the project. */
export const EXPORT_SCRIPT_PATH = join("Assets", "Editor", "LoomworkAssetExport.cs");
export const EXPORT_METHOD = "Loomwork.LoomworkAssetExport.Run";
export const EXPORT_OUTPUT_FLAG = "-loomworkOutput";
/** Optional: export only the model whose provider key ("Area/Name"), name, "Area/Name" or file stem matches (asset-edit previews). */
export const EXPORT_ONLY_FLAG = "-loomworkOnly";
export const EXPORT_LOG_TAG = "[LoomworkAssetExport]";
/** The static method name games can add to hand Loomwork the models they build in code. */
export const PROVIDER_METHOD = "LoomworkAssets";
/** The name 0.9.5 looked for. Still found when a class has no LoomworkAssets(). */
export const LEGACY_PROVIDER_METHOD = "GreenlightAssets";
/** An export that runs longer than this is stopped (the shared hang guard closes a Unity that quit but hangs much sooner). */
export const EXPORT_TIMEOUT_MS = 20 * 60_000;

export const EXPORT_SCRIPT = String.raw`// Written by Loomwork for one model export, and deleted afterwards. Safe to delete.
// Exports models as GLB (binary glTF 2.0) plus manifest.json. See Loomwork's docs/asset-export.md.
#if UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.SceneManagement;

namespace Loomwork
{
    public static class LoomworkAssetExport
    {
        const string Tag = "${EXPORT_LOG_TAG}";
        const int MaxPrefabs = 300;
        const int MaxScenes = 20;
        const int MaxSceneObjects = 200;

        class Entry
        {
            public string name, area, file, source, provider, providerKey;
            public int triangles, materials;
        }

        // Set by ${EXPORT_ONLY_FLAG} "<key, name or file>": only the matching model is exported (fast previews).
        static string only;

        public static void Run()
        {
            int code = 1;
            try
            {
                var args = Environment.GetCommandLineArgs();
                int i = Array.IndexOf(args, "${EXPORT_OUTPUT_FLAG}");
                if (i < 0 || i + 1 >= args.Length) throw new ArgumentException("${EXPORT_OUTPUT_FLAG} <folder> is missing");
                string outDir = args[i + 1];
                int j = Array.IndexOf(args, "${EXPORT_ONLY_FLAG}");
                only = j >= 0 && j + 1 < args.Length && args[j + 1].Trim().Length > 0 ? args[j + 1].Trim() : null;
                if (only != null) Debug.Log(Tag + " Only exporting " + only);
                Directory.CreateDirectory(outDir);
                var entries = new List<Entry>();
                var used = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                ExportCode(outDir, entries, used);
                ExportPrefabs(outDir, entries, used);
                ExportScenes(outDir, entries, used);
                File.WriteAllText(Path.Combine(outDir, "manifest.json"), Manifest(entries), new UTF8Encoding(false));
                Debug.Log(Tag + " Exported " + entries.Count + " models to " + outDir);
                code = 0;
            }
            catch (Exception e)
            {
                Debug.LogError(Tag + " Failed: " + e.Message + "\n" + e);
                code = 1;
            }
            EditorApplication.Exit(code);
        }

        // 1. Project-provided models: every public static ${PROVIDER_METHOD}() returning IEnumerable<KeyValuePair<string, GameObject>>.
        //    A class without one may still have the old name, ${LEGACY_PROVIDER_METHOD}(), which works the same.
        static MethodInfo Provider(Type type, Type wanted)
        {
            foreach (var name in new[] { "${PROVIDER_METHOD}", "${LEGACY_PROVIDER_METHOD}" })
            {
                MethodInfo m;
                try { m = type.GetMethod(name, BindingFlags.Public | BindingFlags.Static, null, Type.EmptyTypes, null); }
                catch { continue; }
                if (m != null && wanted.IsAssignableFrom(m.ReturnType)) return m;
            }
            return null;
        }

        static void ExportCode(string outDir, List<Entry> entries, HashSet<string> used)
        {
            var wanted = typeof(IEnumerable<KeyValuePair<string, GameObject>>);
            foreach (var asm in AppDomain.CurrentDomain.GetAssemblies())
            {
                Type[] types;
                try { types = asm.GetTypes(); }
                catch (ReflectionTypeLoadException e) { types = e.Types.Where(t => t != null).ToArray(); }
                catch { continue; }
                foreach (var type in types)
                {
                    if (type.ContainsGenericParameters) continue;
                    MethodInfo method = Provider(type, wanted);
                    if (method == null) continue;
                    string who = type.FullName + "." + method.Name + "()";
                    string provider = type.FullName + "." + method.Name;
                    IEnumerator<KeyValuePair<string, GameObject>> it;
                    try
                    {
                        var items = (IEnumerable<KeyValuePair<string, GameObject>>)method.Invoke(null, null);
                        if (items == null) continue;
                        it = items.GetEnumerator();
                    }
                    catch (Exception e) { Warn(who + " failed: " + Inner(e)); continue; }
                    int n = 0;
                    for (;;)
                    {
                        KeyValuePair<string, GameObject> kv;
                        try
                        {
                            if (!it.MoveNext()) break;
                            kv = it.Current;
                        }
                        catch (Exception e) { Warn(who + " failed: " + Inner(e)); break; }
                        var go = kv.Value;
                        if (go == null) continue;
                        string area, name;
                        SplitKey(kv.Key, go.name, out area, out name);
                        string key = (kv.Key ?? "").Trim();
                        if (Wanted(area, name, key) && Export(go, area, name, "code", outDir, entries, used, provider, key)) n++;
                        if (!EditorUtility.IsPersistent(go)) UnityEngine.Object.DestroyImmediate(go);
                    }
                    Debug.Log(Tag + " " + who + ": " + n + " models");
                }
            }
        }

        // 2. Prefabs under Assets/.
        static void ExportPrefabs(string outDir, List<Entry> entries, HashSet<string> used)
        {
            int n = 0;
            foreach (var guid in AssetDatabase.FindAssets("t:Prefab", new[] { "Assets" }))
            {
                string path = AssetDatabase.GUIDToAssetPath(guid);
                if (!path.EndsWith(".prefab", StringComparison.OrdinalIgnoreCase)) continue;
                if (n >= MaxPrefabs) { Warn("Stopped at " + MaxPrefabs + " prefabs."); break; }
                GameObject inst = null;
                try
                {
                    var prefab = AssetDatabase.LoadAssetAtPath<GameObject>(path);
                    if (prefab == null || !Wanted(AreaFor(path), prefab.name, null)) continue;
                    if (prefab.GetComponentsInChildren<Renderer>(true).Length == 0) continue;
                    inst = (GameObject)PrefabUtility.InstantiatePrefab(prefab);
                    if (inst != null && Export(inst, AreaFor(path), prefab.name, "prefab", outDir, entries, used)) n++;
                }
                catch (Exception e) { Warn("Prefab " + path + " skipped: " + Inner(e)); }
                finally { if (inst != null) UnityEngine.Object.DestroyImmediate(inst); }
            }
        }

        // 3. Root objects with renderers in the scenes in Build Settings (area = scene name).
        static void ExportScenes(string outDir, List<Entry> entries, HashSet<string> used)
        {
            int n = 0;
            foreach (var s in EditorBuildSettings.scenes.Where(x => x.enabled && File.Exists(x.path)).Take(MaxScenes))
            {
                Scene scene;
                try { scene = EditorSceneManager.OpenScene(s.path, OpenSceneMode.Single); }
                catch (Exception e) { Warn("Scene " + s.path + " skipped: " + Inner(e)); continue; }
                string area = Path.GetFileNameWithoutExtension(s.path);
                foreach (var root in scene.GetRootGameObjects())
                {
                    if (n >= MaxSceneObjects) { Warn("Stopped at " + MaxSceneObjects + " scene objects."); return; }
                    try
                    {
                        if (!Wanted(area, root.name, null) || root.GetComponentsInChildren<Renderer>(true).Length == 0) continue;
                        if (Export(root, area, root.name, "scene", outDir, entries, used)) n++;
                    }
                    catch (Exception e) { Warn("Scene object " + root.name + " skipped: " + Inner(e)); }
                }
            }
        }

        // True when there's no ${EXPORT_ONLY_FLAG} filter, or it names this model by key, name, "Area/Name" or file stem.
        static bool Wanted(string area, string name, string key)
        {
            if (only == null) return true;
            string o = only.EndsWith(".glb", StringComparison.OrdinalIgnoreCase) ? only.Substring(0, only.Length - 4) : only;
            var names = new[] { key, name, area + "/" + name, Safe(area) + "-" + Safe(name) };
            return names.Any(x => x != null && string.Equals(x.Trim(), o, StringComparison.OrdinalIgnoreCase));
        }

        static bool Export(GameObject go, string area, string name, string source, string outDir, List<Entry> entries, HashSet<string> used,
            string provider = null, string providerKey = null)
        {
            var glb = new Glb();
            int root;
            try { root = glb.Node(go.transform, true); }
            catch (Exception e) { Warn(area + "/" + name + " skipped: " + Inner(e)); return false; }
            if (glb.Triangles == 0) return false;
            string stem = Safe(area) + "-" + Safe(name), file = stem + ".glb";
            for (int k = 2; used.Contains(file); k++) file = stem + "-" + k + ".glb";
            used.Add(file);
            File.WriteAllBytes(Path.Combine(outDir, file), glb.ToBytes(root));
            entries.Add(new Entry { name = name, area = area, file = file, source = source, provider = provider, providerKey = providerKey,
                triangles = glb.Triangles, materials = glb.MaterialCount });
            return true;
        }

        static void SplitKey(string key, string fallback, out string area, out string name)
        {
            key = (key ?? "").Trim().Trim('/');
            int slash = key.LastIndexOf('/');
            area = slash > 0 ? key.Substring(0, slash).Trim() : "Other";
            name = slash >= 0 ? key.Substring(slash + 1).Trim() : key;
            if (name.Length == 0) name = fallback;
        }

        static string AreaFor(string assetPath)
        {
            var parts = assetPath.Replace('\\', '/').Split('/');
            var folders = parts.Skip(1).Take(Math.Max(0, parts.Length - 2)).ToArray();
            if (folders.Length >= 3 && folders[0] == "_Project" && folders[1] == "Art") return folders[2];
            if (folders.Length >= 2 && folders[0] == "_Project") return folders[1];
            if (folders.Length >= 1 && folders[0] != "_Project") return folders[0];
            return "Other";
        }

        static string Safe(string s)
        {
            var sb = new StringBuilder();
            foreach (char c in s ?? "") sb.Append(char.IsLetterOrDigit(c) || c == ' ' || c == '_' || c == '-' ? c : '_');
            string r = sb.ToString().Trim();
            if (r.Length > 60) r = r.Substring(0, 60);
            return r.Length == 0 ? "Model" : r;
        }

        static void Warn(string message) { Debug.LogWarning(Tag + " " + message); }
        static string Inner(Exception e) { return (e is TargetInvocationException && e.InnerException != null ? e.InnerException : e).Message; }

        static string Esc(string s)
        {
            var sb = new StringBuilder("\"");
            foreach (char c in s ?? "")
            {
                if (c == '"') sb.Append("\\\"");
                else if (c == '\\') sb.Append("\\\\");
                else if (c < 0x20) sb.Append("\\u").Append(((int)c).ToString("x4"));
                else sb.Append(c);
            }
            return sb.Append('"').ToString();
        }

        static float F(float f) { return float.IsNaN(f) || float.IsInfinity(f) ? 0f : f; }
        static string N(float f) { return F(f).ToString("R", CultureInfo.InvariantCulture); }
        static string N01(float f) { return Mathf.Clamp01(F(f)).ToString("R", CultureInfo.InvariantCulture); }

        static string Manifest(List<Entry> entries)
        {
            var items = entries.Select(e => "{\"name\":" + Esc(e.name) + ",\"area\":" + Esc(e.area) + ",\"file\":" + Esc(e.file) +
                ",\"triangles\":" + e.triangles + ",\"materials\":" + e.materials + ",\"source\":" + Esc(e.source) +
                (e.provider != null ? ",\"provider\":" + Esc(e.provider) + ",\"providerKey\":" + Esc(e.providerKey ?? "") : "") + "}");
            return "[" + string.Join(",\n", items) + "]\n";
        }

        // A tiny GLB writer: positions, normals, UVs, vertex colours, indices per submesh, one material per Unity material
        // (with its base-colour texture embedded), child transforms.
        // Unity is left-handed, glTF right-handed: x is mirrored and triangle winding flipped. glTF's UV origin is the top
        // left, Unity's the bottom left: v is flipped.
        class Glb
        {
            readonly MemoryStream bin = new MemoryStream();
            readonly BinaryWriter bw;
            readonly List<string> views = new List<string>(), accessors = new List<string>(), meshes = new List<string>(),
                nodes = new List<string>(), materials = new List<string>(), images = new List<string>(), samplers = new List<string>(),
                textures = new List<string>();
            readonly List<KeyValuePair<Texture2D, int>> textureIndex = new List<KeyValuePair<Texture2D, int>>();
            bool textureTransform;
            // Larger textures are left out (the viewer reads files up to 50 MB).
            const int MaxTextureBytes = 16 * 1024 * 1024;
            static readonly string[] BaseMaps = { "_BaseMap", "_MainTex", "_BaseColorMap" };
            // Keyed by reference (no instance IDs: Unity 6.x made GetInstanceID obsolete).
            readonly List<KeyValuePair<Material, int>> materialIndex = new List<KeyValuePair<Material, int>>();
            int defaultMaterial = -1;
            class MeshKey { public Mesh mesh; public Material[] mats; public int index; }
            readonly List<MeshKey> meshIndex = new List<MeshKey>();
            readonly Dictionary<int, int> meshTriangles = new Dictionary<int, int>();
            public int Triangles;
            public int MaterialCount { get { return materials.Count; } }

            public Glb() { bw = new BinaryWriter(bin); }

            int View(long offset, long length, int target)
            {
                views.Add("{\"buffer\":0,\"byteOffset\":" + offset + ",\"byteLength\":" + length + ",\"target\":" + target + "}");
                return views.Count - 1;
            }

            // Image bytes have any length: pad so the next accessor starts on a 4-byte boundary.
            void Align4()
            {
                bw.Flush();
                while (bin.Position % 4 != 0) bw.Write((byte)0);
                bw.Flush();
            }

            int Vec2Uv(Vector2[] data)
            {
                Align4();
                long start = bin.Position;
                foreach (var d in data) { bw.Write(F(d.x)); bw.Write(1f - F(d.y)); }
                bw.Flush();
                int view = View(start, bin.Position - start, 34962);
                accessors.Add("{\"bufferView\":" + view + ",\"componentType\":5126,\"count\":" + data.Length + ",\"type\":\"VEC2\"}");
                return accessors.Count - 1;
            }

            // Vertex colours as they are: Unity hands them to shaders unconverted, and glTF's COLOR_0 is linear.
            int Colors(Color[] data)
            {
                Align4();
                long start = bin.Position;
                foreach (var c in data) { bw.Write(Mathf.Clamp01(F(c.r))); bw.Write(Mathf.Clamp01(F(c.g))); bw.Write(Mathf.Clamp01(F(c.b))); bw.Write(Mathf.Clamp01(F(c.a))); }
                bw.Flush();
                int view = View(start, bin.Position - start, 34962);
                accessors.Add("{\"bufferView\":" + view + ",\"componentType\":5126,\"count\":" + data.Length + ",\"type\":\"VEC4\"}");
                return accessors.Count - 1;
            }

            // PNG/JPG files go in as they are; other readable textures are re-encoded as PNG. With -nographics there's no GPU,
            // so a non-readable texture in another format (TGA, PSD...) can't be read back and is left out with a warning.
            static byte[] Encode(Texture2D t, out string mime)
            {
                mime = "image/png";
                string path = AssetDatabase.GetAssetPath(t);
                string ext = string.IsNullOrEmpty(path) ? "" : Path.GetExtension(path).ToLowerInvariant();
                if ((ext == ".png" || ext == ".jpg" || ext == ".jpeg") && File.Exists(path))
                {
                    mime = ext == ".png" ? "image/png" : "image/jpeg";
                    return File.ReadAllBytes(path);
                }
                Texture2D copy = null;
                RenderTexture rt = null;
                var prev = RenderTexture.active;
                try
                {
                    copy = new Texture2D(t.width, t.height, TextureFormat.RGBA32, false);
                    if (t.isReadable) copy.SetPixels32(t.GetPixels32());
                    else if (SystemInfo.graphicsDeviceType != UnityEngine.Rendering.GraphicsDeviceType.Null)
                    {
                        rt = RenderTexture.GetTemporary(t.width, t.height, 0, RenderTextureFormat.ARGB32, RenderTextureReadWrite.sRGB);
                        Graphics.Blit(t, rt);
                        RenderTexture.active = rt;
                        copy.ReadPixels(new Rect(0, 0, t.width, t.height), 0, 0);
                    }
                    else return null;
                    copy.Apply();
                    return copy.EncodeToPNG();
                }
                finally
                {
                    RenderTexture.active = prev;
                    if (rt != null) RenderTexture.ReleaseTemporary(rt);
                    if (copy != null) UnityEngine.Object.DestroyImmediate(copy);
                }
            }

            static string Sampler(Texture t)
            {
                int wrap = t.wrapMode == TextureWrapMode.Clamp ? 33071 : t.wrapMode == TextureWrapMode.Mirror ? 33648 : 10497;
                int filter = t.filterMode == FilterMode.Point ? 9728 : 9729;
                return "{\"magFilter\":" + filter + ",\"minFilter\":" + filter + ",\"wrapS\":" + wrap + ",\"wrapT\":" + wrap + "}";
            }

            // A glTF texture index for a Unity texture (embedded once per GLB), or -1 when it can't be read.
            int TextureFor(Texture t)
            {
                var t2 = t as Texture2D;
                if (t2 == null) return -1;
                foreach (var kv in textureIndex) if (ReferenceEquals(kv.Key, t2)) return kv.Value;
                int result = -1;
                string mime = null;
                byte[] bytes = null;
                bool failed = false;
                try { bytes = Encode(t2, out mime); }
                catch (Exception e) { failed = true; Warn("Texture " + t2.name + " left out: " + Inner(e)); }
                if (bytes == null) { if (!failed) Warn("Texture " + t2.name + " left out: it isn't a PNG or JPG and isn't readable (turn on Read/Write in its import settings)."); }
                else if (bytes.Length > MaxTextureBytes) Warn("Texture " + t2.name + " left out: it's over 16 MB.");
                else if (bytes.Length > 0)
                {
                    Align4();
                    long start = bin.Position;
                    bw.Write(bytes);
                    bw.Flush();
                    views.Add("{\"buffer\":0,\"byteOffset\":" + start + ",\"byteLength\":" + bytes.Length + "}");
                    Align4();
                    images.Add("{\"name\":" + Esc(t2.name) + ",\"bufferView\":" + (views.Count - 1) + ",\"mimeType\":\"" + mime + "\"}");
                    samplers.Add(Sampler(t2));
                    textures.Add("{\"sampler\":" + (samplers.Count - 1) + ",\"source\":" + (images.Count - 1) + "}");
                    result = textures.Count - 1;
                }
                textureIndex.Add(new KeyValuePair<Texture2D, int>(t2, result));
                return result;
            }

            int Vec3(Vector3[] data, bool bounds)
            {
                Align4();
                long start = bin.Position;
                var min = new Vector3(float.MaxValue, float.MaxValue, float.MaxValue);
                var max = new Vector3(float.MinValue, float.MinValue, float.MinValue);
                foreach (var d in data)
                {
                    var v = new Vector3(-F(d.x), F(d.y), F(d.z));
                    bw.Write(v.x); bw.Write(v.y); bw.Write(v.z);
                    min = Vector3.Min(min, v); max = Vector3.Max(max, v);
                }
                bw.Flush();
                int view = View(start, bin.Position - start, 34962);
                string acc = "{\"bufferView\":" + view + ",\"componentType\":5126,\"count\":" + data.Length + ",\"type\":\"VEC3\"";
                if (bounds) acc += ",\"min\":[" + N(min.x) + "," + N(min.y) + "," + N(min.z) + "],\"max\":[" + N(max.x) + "," + N(max.y) + "," + N(max.z) + "]";
                accessors.Add(acc + "}");
                return accessors.Count - 1;
            }

            int Indices(int[] tris)
            {
                Align4();
                long start = bin.Position;
                int count = tris.Length / 3 * 3;
                for (int i = 0; i < count; i += 3) { bw.Write((uint)tris[i]); bw.Write((uint)tris[i + 2]); bw.Write((uint)tris[i + 1]); }
                bw.Flush();
                int view = View(start, bin.Position - start, 34963);
                accessors.Add("{\"bufferView\":" + view + ",\"componentType\":5125,\"count\":" + count + ",\"type\":\"SCALAR\"}");
                return accessors.Count - 1;
            }

            int Material(Material m)
            {
                if (m == null) { if (defaultMaterial >= 0) return defaultMaterial; }
                else foreach (var kv in materialIndex) if (ReferenceEquals(kv.Key, m)) return kv.Value;
                Color c = Color.white;
                float metallic = 0f, smooth = 0.5f;
                string emissive = null, baseTexture = null, alpha = null;
                if (m != null)
                {
                    foreach (var prop in BaseMaps)
                    {
                        if (!m.HasProperty(prop)) continue;
                        var tex = m.GetTexture(prop);
                        if (tex == null) continue;
                        int ti = TextureFor(tex);
                        if (ti >= 0)
                        {
                            baseTexture = "{\"index\":" + ti;
                            Vector2 sc = m.GetTextureScale(prop), of = m.GetTextureOffset(prop);
                            if (sc != Vector2.one || of != Vector2.zero)
                            {
                                // Unity: uv * scale + offset with v up. With glTF's flipped v that's offset (ox, 1 - sy - oy).
                                textureTransform = true;
                                baseTexture += ",\"extensions\":{\"KHR_texture_transform\":{\"offset\":[" + N(of.x) + "," + N(1f - sc.y - of.y) +
                                    "],\"scale\":[" + N(sc.x) + "," + N(sc.y) + "]}}";
                            }
                            baseTexture += "}";
                        }
                        break;
                    }
                    bool clip = m.IsKeywordEnabled("_ALPHATEST_ON") || (m.HasProperty("_AlphaClip") && m.GetFloat("_AlphaClip") > 0.5f);
                    if (clip) alpha = ",\"alphaMode\":\"MASK\",\"alphaCutoff\":" + N01(m.HasProperty("_Cutoff") ? m.GetFloat("_Cutoff") : 0.5f);
                    else if (m.HasProperty("_Surface") && m.GetFloat("_Surface") > 0.5f) alpha = ",\"alphaMode\":\"BLEND\"";
                    if (m.HasProperty("_BaseColor")) c = m.GetColor("_BaseColor");
                    else if (m.HasProperty("_Color")) c = m.GetColor("_Color");
                    if (m.HasProperty("_Metallic")) metallic = m.GetFloat("_Metallic");
                    if (m.HasProperty("_Smoothness")) smooth = m.GetFloat("_Smoothness");
                    else if (m.HasProperty("_Glossiness")) smooth = m.GetFloat("_Glossiness");
                    if (m.HasProperty("_EmissionColor") && m.IsKeywordEnabled("_EMISSION"))
                    {
                        var e = m.GetColor("_EmissionColor").linear;
                        if (e.maxColorComponent > 0f) emissive = "[" + N01(e.r) + "," + N01(e.g) + "," + N01(e.b) + "]";
                    }
                }
                var lin = c.linear;
                var sb = new StringBuilder("{\"name\":" + Esc(m != null ? m.name : "Default"));
                sb.Append(",\"pbrMetallicRoughness\":{\"baseColorFactor\":[" + N01(lin.r) + "," + N01(lin.g) + "," + N01(lin.b) + "," + N01(c.a) +
                          "],\"metallicFactor\":" + N01(metallic) + ",\"roughnessFactor\":" + N01(1f - smooth) +
                          (baseTexture != null ? ",\"baseColorTexture\":" + baseTexture : "") + "}");
                if (emissive != null) sb.Append(",\"emissiveFactor\":" + emissive);
                if (alpha != null) sb.Append(alpha);
                else if (c.a < 0.999f) sb.Append(",\"alphaMode\":\"BLEND\"");
                materials.Add(sb.Append("}").ToString());
                if (m == null) defaultMaterial = materials.Count - 1;
                else materialIndex.Add(new KeyValuePair<Material, int>(m, materials.Count - 1));
                return materials.Count - 1;
            }

            int MeshFor(GameObject go)
            {
                Mesh mesh;
                Material[] mats;
                bool baked = false;
                var smr = go.GetComponent<SkinnedMeshRenderer>();
                if (smr != null && smr.enabled && smr.sharedMesh != null)
                {
                    mesh = new Mesh();
                    smr.BakeMesh(mesh, false); // the current pose; the node's own scale is applied once, by the node
                    mats = smr.sharedMaterials;
                    baked = true;
                }
                else
                {
                    var mf = go.GetComponent<MeshFilter>();
                    var mr = go.GetComponent<MeshRenderer>();
                    if (mf == null || mr == null || !mr.enabled || mf.sharedMesh == null) return -1;
                    mesh = mf.sharedMesh;
                    mats = mr.sharedMaterials;
                }
                try
                {
                    if (!baked)
                    {
                        foreach (var k in meshIndex)
                        {
                            if (ReferenceEquals(k.mesh, mesh) && k.mats.Length == mats.Length && k.mats.Zip(mats, (a, b) => ReferenceEquals(a, b)).All(x => x))
                            {
                                Triangles += meshTriangles[k.index];
                                return k.index;
                            }
                        }
                    }
                    var verts = mesh.vertices;
                    if (verts.Length == 0) return -1;
                    var normals = mesh.normals;
                    var uvs = mesh.uv;
                    var colors = mesh.colors;
                    var prims = new List<string>();
                    int pos = -1, nrm = -1, uv = -1, col = -1, tris = 0;
                    for (int i = 0; i < mesh.subMeshCount; i++)
                    {
                        if (mesh.GetTopology(i) != MeshTopology.Triangles) continue;
                        var idx = mesh.GetTriangles(i);
                        if (idx.Length < 3) continue;
                        if (pos < 0)
                        {
                            pos = Vec3(verts, true);
                            if (normals.Length == verts.Length) nrm = Vec3(normals, false);
                            if (uvs.Length == verts.Length) uv = Vec2Uv(uvs);
                            if (colors.Length == verts.Length) col = Colors(colors);
                        }
                        int acc = Indices(idx);
                        tris += idx.Length / 3;
                        var mat = mats.Length == 0 ? null : mats[Math.Min(i, mats.Length - 1)];
                        int material = Material(mat); // may embed a texture into the buffer; every write is 4-byte aligned
                        prims.Add("{\"attributes\":{\"POSITION\":" + pos + (nrm >= 0 ? ",\"NORMAL\":" + nrm : "") +
                                  (uv >= 0 ? ",\"TEXCOORD_0\":" + uv : "") + (col >= 0 ? ",\"COLOR_0\":" + col : "") +
                                  "},\"indices\":" + acc + ",\"material\":" + material + "}");
                    }
                    if (prims.Count == 0) return -1;
                    meshes.Add("{\"name\":" + Esc(mesh.name) + ",\"primitives\":[" + string.Join(",", prims) + "]}");
                    int index = meshes.Count - 1;
                    meshTriangles[index] = tris;
                    if (!baked) meshIndex.Add(new MeshKey { mesh = mesh, mats = mats, index = index });
                    Triangles += tris;
                    return index;
                }
                finally
                {
                    if (baked) UnityEngine.Object.DestroyImmediate(mesh);
                }
            }

            public int Node(Transform t, bool root)
            {
                var children = new List<int>();
                foreach (Transform child in t)
                {
                    if (child.gameObject.activeSelf) children.Add(Node(child, false));
                }
                int mesh = MeshFor(t.gameObject);
                var sb = new StringBuilder("{\"name\":" + Esc(t.name));
                if (!root)
                {
                    var p = t.localPosition; var r = t.localRotation; var s = t.localScale;
                    sb.Append(",\"translation\":[" + N(-p.x) + "," + N(p.y) + "," + N(p.z) + "]");
                    sb.Append(",\"rotation\":[" + N(r.x) + "," + N(-r.y) + "," + N(-r.z) + "," + N(r.w) + "]");
                    sb.Append(",\"scale\":[" + N(s.x) + "," + N(s.y) + "," + N(s.z) + "]");
                }
                if (mesh >= 0) sb.Append(",\"mesh\":" + mesh);
                if (children.Count > 0) sb.Append(",\"children\":[" + string.Join(",", children) + "]");
                nodes.Add(sb.Append("}").ToString());
                return nodes.Count - 1;
            }

            public byte[] ToBytes(int rootNode)
            {
                bw.Flush();
                byte[] binBytes = bin.ToArray();
                var json = new StringBuilder("{\"asset\":{\"version\":\"2.0\",\"generator\":\"Loomwork\"},\"scene\":0,\"scenes\":[{\"nodes\":[" + rootNode + "]}]");
                json.Append(",\"nodes\":[" + string.Join(",", nodes) + "]");
                if (meshes.Count > 0) json.Append(",\"meshes\":[" + string.Join(",", meshes) + "]");
                if (materials.Count > 0) json.Append(",\"materials\":[" + string.Join(",", materials) + "]");
                if (textures.Count > 0)
                    json.Append(",\"textures\":[" + string.Join(",", textures) + "],\"images\":[" + string.Join(",", images) + "],\"samplers\":[" + string.Join(",", samplers) + "]");
                if (textureTransform) json.Append(",\"extensionsUsed\":[\"KHR_texture_transform\"]");
                if (accessors.Count > 0) json.Append(",\"accessors\":[" + string.Join(",", accessors) + "]");
                if (views.Count > 0) json.Append(",\"bufferViews\":[" + string.Join(",", views) + "]");
                if (binBytes.Length > 0) json.Append(",\"buffers\":[{\"byteLength\":" + binBytes.Length + "}]");
                json.Append("}");
                byte[] jsonBytes = Encoding.UTF8.GetBytes(json.ToString());
                int jsonPad = (4 - jsonBytes.Length % 4) % 4, binPad = (4 - binBytes.Length % 4) % 4;
                bool hasBin = binBytes.Length > 0;
                int total = 12 + 8 + jsonBytes.Length + jsonPad + (hasBin ? 8 + binBytes.Length + binPad : 0);
                using (var ms = new MemoryStream())
                using (var w = new BinaryWriter(ms))
                {
                    w.Write(0x46546C67u); w.Write(2u); w.Write((uint)total);
                    w.Write((uint)(jsonBytes.Length + jsonPad)); w.Write(0x4E4F534Au); w.Write(jsonBytes);
                    for (int i = 0; i < jsonPad; i++) w.Write((byte)0x20);
                    if (hasBin)
                    {
                        w.Write((uint)(binBytes.Length + binPad)); w.Write(0x004E4942u); w.Write(binBytes);
                        for (int i = 0; i < binPad; i++) w.Write((byte)0);
                    }
                    w.Flush();
                    return ms.ToArray();
                }
            }
        }
    }
}
#endif
`;

/**
 * Writes the export script into the project. Returns a cleanup that removes the script, its .meta and, if this created
 * Assets/Editor, that folder and its .meta. An existing file at the path is put back as it was.
 */
export async function writeExportScript(projectPath: string): Promise<() => Promise<void>> {
  await removeLeftoverScript(projectPath, LEGACY_EDITOR_SCRIPTS.export); // project-contract: a 0.9.5 leftover
  const editorDir = join(projectPath, "Assets", "Editor");
  const script = join(projectPath, EXPORT_SCRIPT_PATH);
  const createdDir = !existsSync(editorDir);
  const previous = existsSync(script) ? await readFile(script) : null;
  await mkdir(editorDir, { recursive: true });
  await writeFile(script, EXPORT_SCRIPT, "utf8");
  return async () => {
    if (previous) await writeFile(script, previous);
    else await rm(script, { force: true });
    if (!previous) await rm(`${script}.meta`, { force: true });
    if (createdDir) {
      await rm(editorDir, { recursive: true, force: true });
      await rm(`${editorDir}.meta`, { force: true });
    }
  };
}

/** Batch-mode arguments for an export into `outDir`; `only` limits it to one model (see EXPORT_ONLY_FLAG). */
export function exportArgs(projectPath: string, outDir: string, logPath: string, only?: string): string[] {
  return [
    "-batchmode", "-quit", "-nographics", "-projectPath", projectPath,
    "-executeMethod", EXPORT_METHOD, EXPORT_OUTPUT_FLAG, outDir, "-logFile", logPath,
    ...(only?.trim() ? [EXPORT_ONLY_FLAG, only.trim()] : []),
  ];
}

/** Told when the hang guard fired: Unity logged its quit line, didn't exit, and Loomwork closed it. */
export interface UnityBatchHooks {
  onClosed?: () => void;
}

/** Runs Unity on a project with these args; resolves with the exit code. Throws a plain-English Error when it can't run. */
export type UnityBatchRun = (projectPath: string, args: string[], signal?: AbortSignal, hooks?: UnityBatchHooks) => Promise<number | null>;

export interface UnityBatchRunnerOptions {
  /** Use this instead of finding Unity.exe (tests: node + a fake Unity script). */
  unityCommand?: UnityCommand;
  editorRoots?: string[];
  runProcess?: ProcessRunner;
  gate?: UnityGate;
  gitDirs?: string[];
  timeoutMs?: number;
  /** Hang guard: how long Unity gets to exit after logging its quit line (default 60 s). */
  quitGraceMs?: number;
  /** How often the -logFile is checked for the quit line (default 1 s). */
  logPollMs?: number;
  /** Cleans up a closed Unity's import workers (tests: a fake). */
  killImportWorkers?: ImportWorkerKiller;
  /** On "darwin" the run is refused (default: this machine's). */
  platform?: NodeJS.Platform;
}

/**
 * A Unity runner that finds the editor, waits for the shared gate (RAM check, at most 2 runs) and runs under the
 * shared hang guard (guard.ts, as for checks, tests and builds): a Unity that logs its quit line and then hangs is
 * closed after a grace period, and every run stops at the time limit.
 */
export function createUnityBatchRunner(opts: UnityBatchRunnerOptions = {}): UnityBatchRun {
  const runProcess = opts.runProcess ?? spawnProcess;
  const gate = opts.gate ?? defaultUnityGate;
  const timeoutMs = opts.timeoutMs ?? EXPORT_TIMEOUT_MS;
  const quitGraceMs = opts.quitGraceMs ?? DEFAULT_QUIT_GRACE_MS;
  const logPollMs = opts.logPollMs ?? 1_000;
  const killWorkers = opts.killImportWorkers ?? killImportWorkers;
  return async (projectPath, args, signal, hooks) => {
    if ((opts.platform ?? process.platform) === "darwin") throw new Error(UNITY_ON_MAC_NOTE);
    let cmd = opts.unityCommand;
    if (!cmd) {
      const editor = await findUnityEditor(projectPath, opts.editorRoots ?? DEFAULT_EDITOR_ROOTS);
      if (!editor) {
        const ver = await readEditorVersion(projectPath);
        throw new Error(ver ? `Unity ${ver} isn't installed. Install it from Unity Hub and try again.` : "This isn't a Unity project.");
      }
      cmd = { path: editor.path };
    }
    const command = cmd;
    const env = envWithPath(opts.gitDirs ?? defaultGitDirs(), process.env, command.env);
    try {
      return await gate.run(async (s) => {
        const { code, ending } = await runGuarded({
          runProcess, command, args, cwd: projectPath, env, signal: s, limitMs: timeoutMs, quitGraceMs, logPollMs, killImportWorkers: killWorkers,
        });
        if (s?.aborted) throw new AbortedError();
        if (ending === "timeout") throw new Error(exportTimeoutMessage(timeoutMs));
        if (ending === "closed") {
          hooks?.onClosed?.();
          // Unity said it was done: the manifest decides, not the exit code of a closed process.
          return 0;
        }
        return code;
      }, signal);
    } catch (e) {
      if (e instanceof AbortedError) throw new Error("The export was cancelled.");
      if (e instanceof GateTimeoutError) throw new Error(`No free Unity slot: ${e.message}`);
      throw e;
    }
  };
}

export interface ModelExportResult {
  ok: boolean;
  count: number;
  error?: string;
  logPath: string;
  /** Set when Unity finished but didn't close and Loomwork closed it (the same note checks, tests and builds show). */
  note?: string;
}

export interface ManifestEntry {
  name: string;
  area: string;
  file: string;
  triangles: number;
  materials: number;
  source: "code" | "prefab" | "scene";
  /** Models from a LoomworkAssets() (or old GreenlightAssets()) provider: "Namespace.Class.LoomworkAssets" and the "Area/Name" key it used. */
  provider?: string;
  providerKey?: string;
}

/** Reads and checks manifest.json; null when it's missing or not a list. Bad entries are dropped. */
export async function readManifest(dir: string): Promise<ManifestEntry[] | null> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(join(dir, "manifest.json"), "utf8"));
  } catch {
    return null;
  }
  if (!Array.isArray(raw)) return null;
  const out: ManifestEntry[] = [];
  for (const e of raw) {
    if (!e || typeof e !== "object") continue;
    const r = e as Record<string, unknown>;
    if (typeof r.file !== "string" || !/^[^/\\]+\.glb$/i.test(r.file) || r.file.includes("..")) continue;
    const source = r.source === "prefab" || r.source === "scene" ? r.source : "code";
    out.push({
      name: typeof r.name === "string" && r.name ? r.name : r.file.replace(/\.glb$/i, ""),
      area: typeof r.area === "string" && r.area ? r.area : "Other",
      file: r.file,
      triangles: typeof r.triangles === "number" ? r.triangles : 0,
      materials: typeof r.materials === "number" ? r.materials : 0,
      source,
      ...(typeof r.provider === "string" && r.provider ? { provider: r.provider } : {}),
      ...(typeof r.providerKey === "string" && r.providerKey ? { providerKey: r.providerKey } : {}),
    });
  }
  return out;
}

/** Turns an export that didn't produce a manifest into one plain sentence. */
export function exportFailure(log: string, exitCode: number | null): string {
  const compile = parseCompileErrors(log);
  if (compile.length) {
    const first = compile[0];
    const where = first.file ? ` (${first.file}${first.line ? `:${first.line}` : ""})` : "";
    return `The game has ${compile.length} compile error${compile.length === 1 ? "" : "s"}, so Unity couldn't export: ${first.message}${where}`;
  }
  const tagged = log
    .split(/\r?\n/)
    .filter((l) => l.includes(`${EXPORT_LOG_TAG} Failed`))
    .map((l) => l.replace(EXPORT_LOG_TAG, "").replace(/^\s*Failed:\s*/, "").trim());
  if (tagged.length) return `Unity couldn't export the models: ${tagged.at(-1)}`;
  const tail = lastErrorLines(log, 1)[0];
  const head = exitCode === 0 ? "Unity finished but didn't write any models" : `Unity couldn't export the models (exit code ${exitCode ?? "unknown"})`;
  return tail ? `${head}: ${tail}` : head;
}

/**
 * Exports the models of the Unity project at `projectPath` (a Loomwork worktree) into `outDir`.
 * Writes the export script, runs Unity, removes the script again. Never throws: failures come back as `error`.
 */
export async function exportUnityModels(
  projectPath: string,
  outDir: string,
  run: UnityBatchRun,
  opts: { signal?: AbortSignal; isEditorOpen?: (projectPath: string) => boolean; only?: string; platform?: NodeJS.Platform } = {},
): Promise<ModelExportResult> {
  const logPath = join(projectPath, "Logs", `${LOG_PREFIX}asset-export.log`);
  if ((opts.platform ?? process.platform) === "darwin") return { ok: false, count: 0, error: UNITY_ON_MAC_NOTE, logPath };
  const editorOpen = opts.isEditorOpen ?? realIsEditorOpen;
  // Never write the script into a project an editor has open (it would compile it into the user's session).
  if (editorOpen(projectPath)) return { ok: false, count: 0, error: `A Unity Editor has ${projectPath} open. Close it and export again.`, logPath };
  await mkdir(outDir, { recursive: true });
  await mkdir(join(projectPath, "Logs"), { recursive: true });
  await rm(logPath, { force: true });
  let cleanup: (() => Promise<void>) | null = null;
  let code: number | null;
  let note: string | undefined;
  try {
    cleanup = await writeExportScript(projectPath);
    code = await run(projectPath, exportArgs(projectPath, outDir, logPath, opts.only), opts.signal, { onClosed: () => (note = CLOSED_BY_GREENLIGHT) });
  } catch (e) {
    return { ok: false, count: 0, error: e instanceof Error ? e.message : String(e), logPath };
  } finally {
    await cleanup?.().catch(() => {});
  }
  const manifest = code === 0 ? await readManifest(outDir) : null;
  if (manifest) return { ok: true, count: manifest.length, logPath, ...(note ? { note } : {}) };
  let log = "";
  try {
    log = await readFile(logPath, "utf8");
  } catch {
    // no log: the message falls back to the exit code
  }
  return { ok: false, count: 0, error: exportFailure(log, code), logPath, ...(note ? { note } : {}) };
}
