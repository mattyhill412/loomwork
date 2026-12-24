# Editing models (Assets view)

Open an exported model in the Assets view and press **Edit**. Click a part, change it with simple controls, and see it straight away. **Save to game** then starts a normal quick change: a worker gets the exact values and changes the code, prefab or scene the model comes from. Nothing changes in your game until you merge it.

"Change this…" is still there for changes you'd rather describe in words.

## Which models can be edited

- **Models built in code, prefabs and scene objects**, once they've been exported. See [Model export](asset-export.md).
- Models exported by an older version have no part information. The view offers **Export again**.
- **Other model files** (FBX, OBJ and so on) can't be edited part by part, because they're made in another program. Use "Change this…".
- Exporting needs Windows for now, so on a Mac there's nothing to edit yet.

## The controls

- **Part:** click it in the 3D view (a drag still turns the model), or choose it from the list. The list shows which part is inside which, and tells parts with the same name apart: "Leg (1 of 2)". Picking a group edits the group. A box marks the pick, so colours stay true.
- **Colour and shine** belong to a material, and parts can share one. The panel says so, and you choose "Only this part" or "Everywhere in this model". If the material is a file in your project, only this model changes.
- **Size, height and turn**, and every other axis under **More**. Moves are in Unity units (metres), from where the part is now. Type a number for an exact value. Double-click a label to reset it.
- **Bigger changes:** describe anything the sliders can't do.
- **Undo** (Ctrl+Z), **Redo** (Ctrl+Y) and **Show original**. On a Mac they're Cmd+Z and Cmd+Shift+Z.

Some things can't be changed here, and the panel says why:

- the colour of a part with a texture or vertex colours;
- the place and size of the whole model, which the export doesn't hold.

## Unsaved edits

Edits are kept for each model until the change is merged, even if you close Loomwork. If the model is exported again meanwhile, each edit is matched to its part by path and index. Edits that no longer fit are listed, never put on another part.

## After saving

The card under the model shows where the change is. When it's ready, press **Preview**: you see before and after side by side, and Loomwork compares the new export with every value you asked for and says which ones are in it. Then merge it, or throw it away. If you throw it away, your edits are still there to try again.

## How values are converted

The exported file is glTF, which is right-handed. Unity is left-handed. `unitySpace.ts` is the only place that converts, and everything after it (the panel, the drafts, the worker's brief) uses Unity's own local values.

| | In the file (glTF) | In Unity |
|---|---|---|
| Position | `(x, y, z)` | `(-x, y, z)` |
| Rotation (quaternion) | `(x, y, z, w)` | `(x, -y, -z, w)`, then degrees in Unity's order (z, x, y) |
| Scale | the same | the same |
| Colour | linear | sRGB, as in `new Color()` and the Inspector |
| Shine | roughness | smoothness = 1 - roughness |

## Code

In `app/src/renderer/src/views/assets/`:

- `unitySpace.ts`: the conversions
- `describeModel.ts`: a loaded model's parts, Unity values and materials
- `editModel.ts`: the edits, drafts, plain-word lists and the "did it land" comparison (no three.js)
- `editHistory.ts`: undo and redo
- `editStage.ts`: shows edits in the 3D view, and finds the clicked part
- `EditPanel.tsx`, `PartTree.tsx`, `editSteps.tsx`: the panel, the part list, and the steps with the check after a preview

In `app/src/main/quick/editBrief.ts`: checks the request and writes the worker's brief. The request's types are in `app/src/shared/wave17.ts`.
