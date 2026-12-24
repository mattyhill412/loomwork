import { Color, Euler, MathUtils, Quaternion, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import type { UnityVec3 } from "@shared/wave17";
import { colourToLinear, colourToUnity, degreesBetween, eulerFromQuat, flipShine, hexOf, positionToUnity, quatFromEuler, rgbOf, rotationToGltf, rotationToUnity, tidy, wrapDegrees } from "./unitySpace";

const ANGLES: UnityVec3[] = [[0, 0, 0], [30, 0, 0], [0, 45, 0], [0, 0, 60], [10, 20, 30], [-75, 170, -120], [89, -30, 15], [90, 40, 0], [-90, 0, 0]];

describe("between glTF and Unity", () => {
  it("mirrors x in positions, and never says -0", () => {
    expect(positionToUnity([-1.5, 2, 3])).toEqual([1.5, 2, 3]);
    expect(Object.is(positionToUnity([0, 0, 0])[0], 0)).toBe(true);
    expect(tidy(0.30000001192092896)).toBe(0.3);
  });

  it("reads angles in Unity's order: z, then x, then y", () => {
    for (const a of ANGLES) {
      const [x, y, z] = a.map(MathUtils.degToRad);
      const three = new Quaternion().setFromEuler(new Euler(x, y, z, "YXZ"));
      expect(Math.abs(three.dot(new Quaternion(...quatFromEuler(a))))).toBeCloseTo(1, 10);
      expect(degreesBetween(eulerFromQuat(quatFromEuler(a)), a)).toBeLessThan(0.01);
    }
    expect(eulerFromQuat(quatFromEuler([10, 20, 30]))).toEqual([10, 20, 30]);
  });

  it("turns the same way on both sides", () => {
    // Unity: +90° about y takes forward (z) to right (x). In the file, right is -x.
    const q = new Quaternion(...rotationToGltf([0, 90, 0]));
    const v = new Vector3(0, 0, 1).applyQuaternion(q);
    expect(positionToUnity([v.x, v.y, v.z])).toEqual([1, 0, 0]);
    // Any rotation: turning in the file, then mirroring, is mirroring, then turning in Unity.
    for (const a of ANGLES) {
      const inFile = new Vector3(-0.3, 0.5, 0.8).applyQuaternion(new Quaternion(...rotationToGltf(a)));
      const inUnity = new Vector3(0.3, 0.5, 0.8).applyQuaternion(new Quaternion(...quatFromEuler(a)));
      expect(-inFile.x).toBeCloseTo(inUnity.x, 6);
      expect(inFile.y).toBeCloseTo(inUnity.y, 6);
      expect(inFile.z).toBeCloseTo(inUnity.z, 6);
      expect(degreesBetween(rotationToUnity(rotationToGltf(a)), a)).toBeLessThan(0.01);
    }
  });

  it("compares rotations, not the numbers they're written with", () => {
    expect(degreesBetween([0, 190, 0], [0, -170, 0])).toBeLessThan(1e-6);
    expect(degreesBetween([0, 10, 0], [0, 12, 0])).toBeCloseTo(2, 5);
    expect(degreesBetween([0, 0, 0], [0, 180, 0])).toBeCloseTo(180, 5);
    expect([wrapDegrees(215), wrapDegrees(-180), wrapDegrees(360)]).toEqual([-145, 180, 0]);
  });

  it("keeps colours sRGB on Unity's side, like three.js's own conversion", () => {
    const c = new Color("#2f7fb8");
    expect(hexOf(colourToUnity([c.r, c.g, c.b]))).toBe("#2f7fb8");
    colourToLinear(rgbOf("#2f7fb8")).forEach((v, i) => expect(v).toBeCloseTo([c.r, c.g, c.b][i], 4));
    for (const hex of ["#000000", "#010203", "#7f8081", "#ffffff"]) expect(hexOf(rgbOf(hex))).toBe(hex);
  });

  it("shine is 1 - roughness", () => {
    expect(flipShine(0.3)).toBe(0.7);
    expect(flipShine(1.2)).toBe(0);
  });
});
