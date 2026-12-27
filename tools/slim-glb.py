#!/usr/bin/env python3
"""Trim the downloaded Ready Player Me avatar down to what the game uses.

Strips the hat mesh, flattens the outfit materials to plain fabric (the actor
tints them per character) and drops unused accessors/textures.

Usage:
    gh api "repos/mrdoob/three.js/contents/examples/models/gltf/readyplayer.me.glb?ref=r170" \
        -H "Accept: application/vnd.github.raw" > _models/readyplayer.me.glb
    python3 tools/slim-glb.py      # writes src/game/models/avatar.glb
"""
import json, struct

d=open('_models/readyplayer.me.glb','rb').read()
off=12; clen,ctype=struct.unpack('<II', d[off:off+8])
j=json.loads(d[off+8:off+8+clen])
binoff=off+8+clen
blen,btype=struct.unpack('<II', d[binoff:binoff+8])
binc=d[binoff+8:binoff+8+blen]

KEEP_FLAT={'Wolf3D_Outfit_Top','Wolf3D_Outfit_Bottom','Wolf3D_Outfit_Footwear'}

# 1. unlink the cowboy hat mesh
removed=set()
for n in j['nodes']:
    if n.get('mesh') is not None and j['meshes'][n['mesh']].get('name')=='Mesh':
        removed.add(n['mesh']); n.pop('mesh', None)
for mi in removed:
    j['meshes'][mi]={'name':'empty','primitives':[]}

# 2. outfits become flat fabric
for m in j['materials']:
    if m.get('name') in KEEP_FLAT:
        nm=m['name']
        m.clear()
        m.update({'name':nm,'pbrMetallicRoughness':{'baseColorFactor':[1,1,1,1],'metallicFactor':0.0,'roughnessFactor':0.9}})

# 3. which materials / accessors are still used
used_mats=set(); used_acc=set()
for me in j['meshes']:
    for pr in me.get('primitives',[]):
        for v in pr.get('attributes',{}).values(): used_acc.add(v)
        if 'indices' in pr: used_acc.add(pr['indices'])
        if 'material' in pr: used_mats.add(pr['material'])
for sk in j.get('skins',[]):
    if 'inverseBindMatrices' in sk: used_acc.add(sk['inverseBindMatrices'])
for an in j.get('animations',[]):
    for s in an['samplers']:
        used_acc.add(s['input']); used_acc.add(s['output'])

matmap={o:n for n,o in enumerate(sorted(used_mats))}
j['materials']=[j['materials'][o] for o in sorted(used_mats)]
for me in j['meshes']:
    for pr in me.get('primitives',[]):
        if 'material' in pr: pr['material']=matmap[pr['material']]

# 4. textures referenced by the surviving materials
used_tex=set()
def gather(o):
    if isinstance(o,dict):
        if isinstance(o.get('index'),int): used_tex.add(o['index'])
        for v in o.values(): gather(v)
    elif isinstance(o,list):
        for v in o: gather(v)
for m in j['materials']: gather(m)
imgmap={}; smpmap={}; texmap={}
used_img=set(); used_smp=set()
for t in sorted(used_tex):
    tex=j['textures'][t]
    if 'source' in tex: used_img.add(tex['source'])
    if 'sampler' in tex: used_smp.add(tex['sampler'])
texmap={o:n for n,o in enumerate(sorted(used_tex))}
imgmap={o:n for n,o in enumerate(sorted(used_img))}
smpmap={o:n for n,o in enumerate(sorted(used_smp))}
j['textures']=[j['textures'][o] for o in sorted(used_tex)]
for t in j['textures']:
    if 'source' in t: t['source']=imgmap[t['source']]
    if 'sampler' in t: t['sampler']=smpmap[t['sampler']]
j['images']=[j['images'][o] for o in sorted(used_img)]
if 'samplers' in j: j['samplers']=[j['samplers'][o] for o in sorted(used_smp)]
def remap(o):
    if isinstance(o,dict):
        for k,v in list(o.items()):
            if k=='index' and isinstance(v,int): o[k]=texmap[v]
            else: remap(v)
    elif isinstance(o,list):
        for v in o: remap(v)
for m in j['materials']: remap(m)
assert all(t.get('source',0) < len(j['images']) for t in j['textures'])

# 5. buffer views / bin
used_bv=set()
for a in j['accessors']:
    if 'bufferView' in a: used_bv.add(a['bufferView'])
for im in j['images']:
    if 'bufferView' in im: used_bv.add(im['bufferView'])
new_bin=bytearray(); bvm={}; newbvs=[]
for old in sorted(used_bv):
    bv=j['bufferViews'][old]
    while len(new_bin)%4: new_bin.append(0)
    chunk=binc[bv.get('byteOffset',0):bv.get('byteOffset',0)+bv['byteLength']]
    nb={'buffer':0,'byteOffset':len(new_bin),'byteLength':len(chunk)}
    for k in ('byteStride','target'):
        if k in bv: nb[k]=bv[k]
    bvm[old]=len(newbvs); newbvs.append(nb)
    new_bin+=chunk
j['bufferViews']=newbvs
for a in j['accessors']:
    if 'bufferView' in a: a['bufferView']=bvm[a['bufferView']]
for im in j['images']:
    if 'bufferView' in im: im['bufferView']=bvm[im['bufferView']]
j['buffers']=[{'byteLength':len(new_bin)}]

js=json.dumps(j,separators=(',',':')).encode()
while len(js)%4: js+=b' '
while len(new_bin)%4: new_bin.append(0)
total=12+8+len(js)+8+len(new_bin)
out=bytearray()
out+=struct.pack('<III',0x46546C67,2,total)
out+=struct.pack('<II',len(js),0x4E4F534A)+js
out+=struct.pack('<II',len(new_bin),0x004E4942)+bytes(new_bin)
open('src/game/models/avatar.glb','wb').write(bytes(out))
print('old',len(d),'new',len(out),'images',[im.get('name') for im in j['images']])
print('materials',[m['name'] for m in j['materials']])
print('meshes',[(m.get('name'),len(m.get('primitives',[]))) for m in j['meshes']])
