# Credits

## 3D characters

**Secret Agent Male Character — Lower-Poly Version** (39.2k tris)
by [Sho 80](https://sketchfab.com/sho80) — [Sketchfab](https://sketchfab.com/3d-models/secret-agent-male-character-lower-poly-version-a708e7ddbbd14d929b4d364d5d9e9af8)
Licence: [CC BY 4.0](http://creativecommons.org/licenses/by/4.0/)

Shipped in the game as `public/agent.glb`. The model came without a skeleton, so
`tools/rig-character.mjs` grafts the Mixamo rig from the Ready Player Me avatar
onto it and `tools/bake-clips.mjs` re-bakes the idle/walk/run cycles onto that
rig. Textures were downscaled from 4k to 2048/512/1024 to keep the download sane;
no other modification was made.

**Ready Player Me "Wolf3D" male avatar** (via the three.js example assets,
`examples/models/gltf/readyplayer.me.glb`) — used for the default NPC body.

**Mixamo** (Adobe) — the animation clips and the skeleton convention the whole
cast is retargeted onto.

**Mixamo "Walking" motion** (`Walking (1).fbx`, in the repository root) — the walk
cycle every NPC now plays. `tools/bake-clips.mjs --walk="Walking (1).fbx"` retargets
it onto the game rigs, strips its root motion and stores the ground speed it was
authored for, so the feet stay planted at any walking pace.
