# INVERT vehicle and track assets

`build_assets.py` is the editable Blender source for both craft, the checkpoint gate, and the plasma barrier. Run it with Blender 4.5 LTS from the repository root.

```powershell
blender --background --factory-startup --python-exit-code 1 --python art/build_assets.py -- --review --export
```

Use `--asset player-craft` to build a single asset. The script writes Cycles PNGs to `art/previews` and Draco-compressed GLBs to `public/models`. The GLBs embed their PBR textures. Texture sources are recorded in [SOURCES.md](../public/textures/SOURCES.md).

All GLBs use +Z forward, +Y up, and an identity transform at the model origin. Gate and barrier origins are at the center of their span and height. Place their feet on the track by offsetting the origin by 2.71 units for the gate or 1.02 units for the barrier along the local up axis.
