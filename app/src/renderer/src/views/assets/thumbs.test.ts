// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { installBridge, type MockBridge } from "../../test/mockBridge";
import { clearThumbs, contentHash, forgetThumbs, requestThumb, THUMB_CACHE_BYTES, thumbCacheSize } from "./thumbs";

const renderModelThumb = vi.hoisted(() => vi.fn());
vi.mock("./renderModelThumb", () => ({ renderModelThumb }));

let api: MockBridge;
let bytesFor: (path: string) => Uint8Array;
const model = (path: string, stamp = "1") => requestThumb("model", { projectId: "p1", path, ext: "glb", stamp });
const image = (path: string, stamp = "1") => requestThumb("image", { projectId: "p1", path, ext: "png", stamp });

beforeEach(() => {
  clearThumbs();
  api = installBridge();
  bytesFor = (path) => new TextEncoder().encode(path);
  api.assetsFile.mockImplementation(async (_id: string, path: string) => {
    const bytes = bytesFor(path);
    return { path, mime: "image/png", sizeBytes: bytes.length, bytes };
  });
  renderModelThumb.mockReset().mockImplementation(async (b: Uint8Array) => `data:${new TextDecoder().decode(b)}`);
  let n = 0;
  URL.createObjectURL = vi.fn(() => `blob:${++n}`);
  URL.revokeObjectURL = vi.fn();
});

describe("thumbnails", () => {
  it("draws a model once, however many ask", async () => {
    expect(await Promise.all([model("a").promise, model("a").promise])).toEqual(["data:a", "data:a"]);
    expect(await model("a").promise).toBe("data:a");
    expect(renderModelThumb).toHaveBeenCalledTimes(1);
  });

  it("skips rows that scrolled away before their turn", async () => {
    const first = model("a");
    const gone = Array.from({ length: 50 }, (_, i) => model(`gone${i}`));
    const last = model("z");
    gone.forEach((t) => t.release());
    expect(await gone[0].promise).toBeNull();
    expect([await first.promise, await last.promise]).toEqual(["data:a", "data:z"]);
    expect(renderModelThumb).toHaveBeenCalledTimes(2);
    // It can be asked for again.
    expect(await model("gone0").promise).toBe("data:gone0");
  });

  it("keeps the picture when a new export wrote the same content, and draws changed ones again", async () => {
    await model("a").promise;
    forgetThumbs("p1");
    expect(await model("a", "2").promise).toBe("data:a");
    expect(api.assetsFile).toHaveBeenCalledTimes(2);
    expect(renderModelThumb).toHaveBeenCalledTimes(1);
    bytesFor = () => new TextEncoder().encode("new");
    expect(await model("a", "3").promise).toBe("data:new");
  });

  it("doesn't try a model that can't be drawn twice", async () => {
    renderModelThumb.mockRejectedValue(new Error("bad"));
    expect(await model("a").promise).toBeNull();
    expect(await model("a").promise).toBeNull();
    expect(renderModelThumb).toHaveBeenCalledTimes(1);
  });

  it("frees the oldest images over its budget", async () => {
    const big = THUMB_CACHE_BYTES / 4;
    bytesFor = (path) => new Uint8Array(big).fill(Number(path));
    for (let i = 1; i <= 4; i++) await image(String(i)).promise;
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    await image("1").promise; // used again: 2 is now the oldest
    await image("5").promise;
    expect(vi.mocked(URL.revokeObjectURL).mock.calls).toEqual([["blob:2"]]);
    expect(thumbCacheSize()).toEqual({ pictures: 4, bytes: THUMB_CACHE_BYTES });
  });

  it("hashes by content", () => {
    expect(contentHash(new Uint8Array([1, 2]))).toBe(contentHash(new Uint8Array([1, 2])));
    expect(new Set([[1, 2], [2, 1], [1, 2, 0], []].map((b) => contentHash(new Uint8Array(b)))).size).toBe(4);
  });
});
