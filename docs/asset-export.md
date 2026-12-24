# Model export (Assets view)

Many games build their models in C# at runtime instead of shipping model files. For example, a game built entirely from code has no FBX or OBJ files at all. A file browser alone would show almost nothing for them. So the Assets view can also **export** the models a game builds, and show them in its 3D viewer next to the real files.

## What happens when you press "Export models"

1. **Getting the project ready.** Loomwork uses its own worktree at `<worktree folder>\<project id>\_assets`, on a detached `dev`. That's not the main checkout (your open editor), and not `_integrate` (merges and builds use that one). The first time, it seeds `Library\` by copying from `_integrate\Library` when that exists, otherwise from the main checkout. That makes Unity's first import much faster.
2. **Exporting models.** Loomwork writes `Assets/Editor/LoomworkAssetExport.cs` into `_assets` only, and runs Unity through the shared Unity gate (free-RAM check, at most 2 Unity runs at once):

   ```
   Unity.exe -batchmode -quit -nographics -projectPath <_assets>
     -executeMethod Loomwork.LoomworkAssetExport.Run
     -loomworkOutput <userData>\assets\<project id>\export-new
     -logFile <_assets>\Logs\loomwork-asset-export.log
   ```

   Afterwards it removes the script (and its `.meta`) and resets the worktree to a clean `dev`. If the export runs longer than 20 minutes, Loomwork stops it.
3. On success the new models replace `<userData>\assets\<project id>\export\`, and Unity's log is kept there as `unity-export.log`. If the export fails, the previous export is kept and the view shows why.

## Where the models come from, in order

1. **Your code (the main source).** Any `public static` method named `LoomworkAssets`, with no parameters, in any loaded assembly, that returns `IEnumerable<KeyValuePair<string, GameObject>>`. The key is `"Area/Name"`: the area groups the model in the Assets view, for example `"Enemies/Frog Boss"`. Loomwork finds these by reflection, so **your game needs no reference to Loomwork**. It's only a naming convention.
2. **Prefabs** under `Assets/` (up to 300): each is instantiated, exported, then destroyed. The area comes from its folder, the same way as for files.
3. **Scenes** in Build Settings (up to 20 scenes, 200 objects in total): each root object that has renderers. The area is the scene's name.

## Adding models from code

Put a class like this anywhere in the game, for example `Assets/_Project/Scripts/Editor/LoomworkModels.cs`. An editor-only folder keeps it out of player builds:

```csharp
using System.Collections.Generic;
using UnityEngine;

public static class LoomworkModels
{
    // Found by name. Loomwork calls it during an export, in batch mode.
    public static IEnumerable<KeyValuePair<string, GameObject>> LoomworkAssets()
    {
        yield return new KeyValuePair<string, GameObject>("Enemies/Frog Boss", FrogBuilder.Build(boss: true));
        yield return new KeyValuePair<string, GameObject>("Enemies/Frog", FrogBuilder.Build(boss: false));
        yield return new KeyValuePair<string, GameObject>("Props/Flag", FlagBuilder.Build());
    }
}
```

Notes:

- Return freshly built objects. Loomwork destroys each one after exporting it (unless it's an asset on disk, such as a prefab you loaded).
- If one model throws, it's skipped, a warning is written to the log, and the rest still export.
- Any assembly works, editor or runtime. If the folder belongs to an `.asmdef`, the method lives in that assembly, which is fine too.
- Edit-mode rules apply: `Awake`/`Start` don't run, so build the meshes directly (the same code your runtime builder calls).

## What gets exported

Each model is written as one **GLB** (binary glTF 2.0) file by a small writer inside the script (no packages):

- the object and its active children, with their local transforms;
- mesh positions, normals and triangles for each submesh (skinned meshes are baked in their current pose);
- one material for each Unity material: base colour from `_BaseColor` or `_Color`, metallic and smoothness, and the emission colour when `_EMISSION` is on;
- **no textures yet.**

Unity is left-handed and glTF is right-handed, so x is mirrored and the triangle winding is flipped.

`manifest.json` lists the models:

```json
[{ "name": "Frog Boss", "area": "Enemies", "file": "Enemies-Frog Boss.glb", "triangles": 1200, "materials": 3, "source": "code" }]
```

`source` is `"code"`, `"prefab"` or `"scene"`. The Assets view shows exported models as `kind: "model"`, `source: "export"`, with paths like `export/Enemies-Frog Boss.glb`.

## Code

- Script, runner and failure messages: `app/src/main/engines/unity/assetExport.ts`
- Worktree, seeding and the export folder: `app/src/main/assets/service.ts`
- Scanning `Assets/` and merging the manifest: `app/src/main/assets/scan.ts`
