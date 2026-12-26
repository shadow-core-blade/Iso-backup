import * as THREE from 'three';
import {settings} from './js/settings.js';
import {hash,smooth,noise,height,biome} from './js/terrain.js';
import {loadPlayerModel} from './js/player-model.js';
const SKY_BG_COLOR=new THREE.Color(0x78b7ff);
const SKY_HORIZON_COLOR=new THREE.Color(0xa6d4ff);
const VOID_BG_COLOR=new THREE.Color(0x1e1e1e);
const scene=new THREE.Scene();scene.background=SKY_BG_COLOR.clone();scene.fog=null;
// Keep gameplay coordinates unchanged while rendering every world unit at half size.
const worldRoot=new THREE.Group();worldRoot.scale.setScalar(1);scene.add(worldRoot);
const CAMERA_DISTANCE_SCALE=8;
const DEFAULT_CAMERA_DISTANCE=24*CAMERA_DISTANCE_SCALE;
const DEFAULT_HALF_HEIGHT=18;
// Keep terrain inside the camera depth range with clean precision while using a PerspectiveCamera matched to the existing framing.
const isoCamera=new THREE.PerspectiveCamera(2*Math.atan(DEFAULT_HALF_HEIGHT/DEFAULT_CAMERA_DISTANCE)*180/Math.PI,innerWidth/Math.max(innerHeight,1),2,1500);
const camera=isoCamera;
let cameraYaw=Math.PI/4,cameraPitch=.82,cameraTargetYaw=cameraYaw,cameraTargetPitch=cameraPitch,cameraDistance=DEFAULT_CAMERA_DISTANCE,dragging=false,dragMoved=false,lastPointerX=0,lastPointerY=0;
const renderer=new THREE.WebGLRenderer({antialias:false,alpha:false,powerPreference:'high-performance',stencil:false});
renderer.setClearColor(scene.background,1);
let resolutionPercent=Math.max(25,Math.min(100,Number(settings.resolution)||100));
let renderScale=1;
function applyResolution(){
 resolutionPercent=Math.max(25,Math.min(100,Number(settings.resolution)||100));
 settings.resolution=resolutionPercent;
 const baseDpr=Math.max(.5,Math.min(2,window.devicePixelRatio||1));
 renderScale=Math.max(.25,Math.min(2,baseDpr*(resolutionPercent/100)));
 renderer.setPixelRatio(renderScale);
 renderer.setSize(window.innerWidth,window.innerHeight,false);
}
applyResolution();
renderer.outputColorSpace=THREE.SRGBColorSpace;renderer.shadowMap.enabled=false;isoCamera.zoom=1;isoCamera.updateProjectionMatrix();document.body.appendChild(renderer.domElement);
const hemiLight=new THREE.HemisphereLight(0xd9efff,0x586344,1.8);scene.add(hemiLight);
const sun=new THREE.DirectionalLight(0xfff1d2,1.65);sun.position.set(-35,65,25);sun.castShadow=false;sun.shadow.mapSize.set(512,512);sun.shadow.camera.left=-42;sun.shadow.camera.right=42;sun.shadow.camera.top=42;sun.shadow.camera.bottom=-42;sun.shadow.bias=-0.00035;scene.add(sun);
const playerLight=new THREE.PointLight(0xffb55a,0,14,1.7);scene.add(playerLight);
let playerLightOn=false;
const LIGHT_R=12,LIGHT_DIM=LIGHT_R*2+1,LIGHT_ATLAS_SIZE=LIGHT_DIM*5;
const lightAtlasData=new Uint8Array(LIGHT_ATLAS_SIZE*LIGHT_ATLAS_SIZE*4);
const lightTex=new THREE.DataTexture(lightAtlasData,LIGHT_ATLAS_SIZE,LIGHT_ATLAS_SIZE,THREE.RGBAFormat,THREE.UnsignedByteType);
lightTex.magFilter=THREE.NearestFilter;lightTex.minFilter=THREE.NearestFilter;
lightTex.wrapS=THREE.ClampToEdgeWrapping;lightTex.wrapT=THREE.ClampToEdgeWrapping;
lightTex.generateMipmaps=false;lightTex.flipY=false;lightTex.needsUpdate=true;
const miningUniforms={
 uMiningActive:{value:0},
 uPlayerWorld:{value:new THREE.Vector3(0,0,0)},
 uFeetY:{value:0},
 uCamHoriz:{value:new THREE.Vector2(-Math.SQRT1_2,-Math.SQRT1_2)},
 uCaveRadius:{value:settings.miningRadius??8},
 uCaveHeight:{value:settings.miningHeight??4},
 uCaveDepth:{value:10},
 uHemiSky:{value:new THREE.Color(0xd9efff).multiplyScalar(1.8/Math.PI)},
 uHemiGround:{value:new THREE.Color(0x586344).multiplyScalar(1.8/Math.PI)},
 uSunColor:{value:new THREE.Color(0xfff1d2).multiplyScalar(1.65/Math.PI)},
 uSunDir:{value:new THREE.Vector3(-35,65,25).normalize()},
 uOutlineColor:{value:new THREE.Color(0x101510)},
 uPlayerLightPos:{value:new THREE.Vector3(0,0,0)},
 uPlayerLightIntensity:{value:0},
 uLightTex:{value:lightTex},
 uLightOrigin:{value:new THREE.Vector3(0,0,0)},
 uLightReady:{value:0},
 uCaveOccludeActive:{value:0},
 uTransparencyOpacity:{value:settings.transparencyOpacity/100},
 uTransparencyRadius:{value:settings.transparencyRadius??3},
 uOutlineWidth:{value:settings.outlineWidth??0.08},
 uToCam:{value:new THREE.Vector3(0.5,0.7,0.5).normalize()},
 uPlayerCenter:{value:new THREE.Vector3(0,0,0)},
 uFogColor:{value:SKY_BG_COLOR.clone()},
 uFogHorizonColor:{value:SKY_HORIZON_COLOR.clone()},
 uFogStart:{value:112},
 uFogEnd:{value:224}
};
let miningMode=false,smoothCaveOcclude=0,caveOccludeTarget=0,cachedOccludeKey='';
const camHorizVec=new THREE.Vector2(),toCamVec=new THREE.Vector3();
const terrainVertexShader=`
attribute float aSkyLight;
varying vec3 vColor;
varying vec3 vNormalDir;
varying vec3 vWorldPos;
varying float vSkyLight;
void main() {
 vColor = color;
 vSkyLight = aSkyLight;
 vNormalDir = normalize(mat3(modelMatrix) * normal);
 vec4 worldPosition = modelMatrix * vec4(position, 1.0);
 vWorldPos = worldPosition.xyz;
 gl_Position = projectionMatrix * viewMatrix * worldPosition;
}
`;
const caveCutHelpers=`
uniform float uMiningActive;
uniform vec3 uPlayerWorld;
uniform float uFeetY;
uniform vec2 uCamHoriz;
uniform float uCaveRadius;
uniform float uCaveHeight;
uniform float uCaveDepth;
uniform float uCaveOccludeActive;
uniform float uTransparencyOpacity;
uniform float uTransparencyRadius;
uniform vec3 uToCam;
uniform vec3 uPlayerCenter;

bool isOutsideCaveSlice(vec3 wp, vec3 rawNormal) {
 if (uMiningActive < 0.5) return false;
 vec3 nRaw = normalize(rawNormal);
 vec3 voxel = floor(wp - nRaw * 0.05);
 vec3 blockCenter = voxel + 0.5;
 vec2 deltaXZ = blockCenter.xz - uPlayerWorld.xz;
 if (abs(deltaXZ.x) > uCaveRadius + 0.502 || abs(deltaXZ.y) > uCaveRadius + 0.502) return true;
 if (blockCenter.y < uFeetY - uCaveDepth - 0.502 || blockCenter.y > uFeetY + uCaveHeight + 0.502) return true;
 // In M mining mode, cleanly remove whole blocks on the camera side without ever cutting background blocks behind the player.
 if (voxel.y >= floor(uFeetY + 0.05)) {
  float horizFront = dot(deltaXZ, uCamHoriz);
  if (horizFront < 0.15) return true;
 }
 return false;
}

 bool isCameraSideOccluded(vec3 wp, vec3 rawNormal, bool isOutline) {
 if (uMiningActive >= 0.5 || uCaveOccludeActive < 0.5) return false;
 // uTransparencyOpacity: 0.0 = 0% transparent (solid), 1.0 = 100% transparent (hidden).
 if (uTransparencyOpacity <= 0.001) return false;
 vec3 nRaw = normalize(rawNormal);
 vec3 voxel = floor(wp - nRaw * 0.05);
 // Never hide floor blocks at or below the player's feet.
 if (voxel.y < floor(uFeetY + 0.05)) return false;
 vec3 blockCenter = voxel + 0.5;
 // Never hide background blocks behind the player.
 vec2 deltaXZ = blockCenter.xz - uPlayerWorld.xz;
 float horizFront = dot(deltaXZ, uCamHoriz);
 if (horizFront > 0.15) return false;
 vec3 v = blockCenter - uPlayerCenter;
 float t = dot(v, uToCam);
 if (isOutline) {
  if (dot(wp.xz - uPlayerWorld.xz, uCamHoriz) > 0.15) return false;
  vec3 vo = wp - uPlayerCenter;
  float to = dot(vo, uToCam);
  if (to <= 0.05) return false;
  vec3 po = vo - uToCam * to;
  float ro = max(1.0, uTransparencyRadius) - 0.02;
  return dot(po, po) < ro * ro;
 }
 if (t <= 0.05) return false;
 vec3 perp = v - uToCam * t;
 float distSq = dot(perp, perp);
 float r = max(1.0, uTransparencyRadius);
 if (distSq >= r * r) return false;
 return true;
}
`;
const lightAtlasHelpers=`
uniform sampler2D uLightTex;
uniform vec3 uLightOrigin;
uniform float uLightReady;

vec2 fetchLightCell(vec3 local) {
 if (local.x < 0.0 || local.x > 24.0 || local.y < 0.0 || local.y > 24.0 || local.z < 0.0 || local.z > 24.0) {
  return vec2(-1.0);
 }
 float sy = floor(local.y / 5.0);
 float sx = local.y - sy * 5.0;
 vec2 uv = (vec2(sx * 25.0 + local.x, sy * 25.0 + local.z) + 0.5) / 125.0;
 vec4 s = texture2D(uLightTex, uv);
 return s.a > 0.5 ? s.rg : vec2(-1.0);
}

vec2 sampleLightAtlas(vec3 samplePos) {
 if (uLightReady < 0.5) return vec2(0.0);
 vec3 p = samplePos - uLightOrigin + 12.0 - 0.5;
 vec3 i0 = floor(p);
 vec3 f = clamp(p - i0, 0.0, 1.0);
 vec2 sum = vec2(0.0);
 float wSum = 0.0;
 for (int dx = 0; dx <= 1; dx++) {
  float wx = dx == 0 ? (1.0 - f.x) : f.x;
  for (int dy = 0; dy <= 1; dy++) {
   float wy = dy == 0 ? (1.0 - f.y) : f.y;
   for (int dz = 0; dz <= 1; dz++) {
    float wz = dz == 0 ? (1.0 - f.z) : f.z;
    vec2 cell = fetchLightCell(i0 + vec3(float(dx), float(dy), float(dz)));
    if (cell.x >= 0.0) {
     float w = wx * wy * wz;
     sum += cell * w;
     wSum += w;
    }
   }
  }
 }
 if (wSum > 0.0001) return sum / wSum;
 vec2 c = fetchLightCell(floor(samplePos - uLightOrigin + 12.0));
 return c.x >= 0.0 ? c : vec2(0.0);
}
`;
const terrainLightingHelpers=`
${lightAtlasHelpers}
uniform vec3 uHemiSky;
uniform vec3 uHemiGround;
uniform vec3 uSunColor;
uniform vec3 uSunDir;
uniform vec3 uPlayerLightPos;
uniform float uPlayerLightIntensity;
varying vec3 vColor;
varying vec3 vNormalDir;
varying vec3 vWorldPos;
varying float vSkyLight;

float computePlayerLightFactor(vec3 worldPos, vec3 n) {
 if (uPlayerLightIntensity <= 0.001) return 0.0;
 vec3 toLight = uPlayerLightPos - worldPos;
 float distSq = dot(toLight, toLight);
 if (distSq > 132.25) return 0.0;
 vec2 vis = sampleLightAtlas(worldPos + n * 0.42);
 float directVis = vis.r;
 float bounceVis = vis.g;
 if (directVis <= 0.001 && bounceVis <= 0.001) return 0.0;
 float dist = sqrt(max(distSq, 0.0001));
 vec3 lDir = toLight / dist;
 float atten = uPlayerLightIntensity / (1.0 + distSq * 0.14);
 float rangeFade = clamp(1.0 - dist / 12.0, 0.0, 1.0);
 rangeFade = rangeFade * rangeFade * rangeFade * (rangeFade * (rangeFade * 6.0 - 15.0) + 10.0);
 float lambert = max(dot(n, lDir), 0.42);
 return (directVis * lambert * 1.38 + bounceVis * 0.80) * atten * rangeFade;
}

uniform vec3 uFogColor;
uniform vec3 uFogHorizonColor;
uniform float uFogStart;
uniform float uFogEnd;

vec3 applyWorldFog(vec3 col, vec3 worldPos) {
 vec2 fd = worldPos.xz - uPlayerCenter.xz;
 float dist = length(fd);
 if (dist <= uFogStart) return col;
 float f = clamp((dist - uFogStart) / max(uFogEnd - uFogStart, 0.001), 0.0, 1.0);
 f = f * f * (3.0 - 2.0 * f);
 float mid = f * (1.0 - f) * 4.0;
 vec3 shade = mix(uFogColor, uFogHorizonColor, mid * 0.45);
 float blend = f * (0.75 + 0.25 * f);
 return mix(col, shade, blend);
}

vec3 computeVoxelLightWithLocal(vec3 baseCol, vec3 worldNormal, float skyLight, float localAmt) {
 vec3 n = normalize(worldNormal);
 if (!gl_FrontFacing) n = -n;
 float hemiMix = 0.5 * n.y + 0.5;
 vec3 indirect = mix(uHemiGround, uHemiSky, hemiMix);
 vec3 direct = uSunColor * max(dot(n, uSunDir), 0.0);
 vec3 skyLighting = (indirect + direct) * skyLight;
 vec3 localLighting = vec3(1.0, 0.84, 0.56) * (localAmt + 0.09 * smoothstep(0.0, 0.85, localAmt));
 vec3 lit = baseCol * (skyLighting + localLighting);
 vec3 over = max(vec3(0.0), lit - vec3(0.82));
 return lit - (over * over) / (over + vec3(0.72));
}
`;
const mat=new THREE.ShaderMaterial({
 vertexColors:true,
 side:THREE.DoubleSide,
 transparent:false,
 depthTest:true,
 depthWrite:true,
 vertexShader:terrainVertexShader,
 fragmentShader:`
${caveCutHelpers}
${terrainLightingHelpers}
void main() {
 if (isOutsideCaveSlice(vWorldPos, vNormalDir) || isCameraSideOccluded(vWorldPos, vNormalDir, false)) {
  discard;
 }
 vec3 n = normalize(vNormalDir);
 if (!gl_FrontFacing) n = -n;
 float localAmt = computePlayerLightFactor(vWorldPos, n);
 float totalLight = vSkyLight + localAmt;
 if (totalLight <= 0.008) {
  if (length(vWorldPos - uPlayerCenter) > 3.2) discard;
  gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
  #include <colorspace_fragment>
  return;
 }
 vec3 lit = computeVoxelLightWithLocal(vColor, vNormalDir, vSkyLight, localAmt);
 lit = applyWorldFog(lit, vWorldPos);
 gl_FragColor = vec4(lit, 1.0);
 #include <colorspace_fragment>
}
`
});
mat.uniforms=miningUniforms;

const terrainOutlineMat=new THREE.ShaderMaterial({
 side:THREE.DoubleSide,
 transparent:false,
 depthTest:true,
 depthWrite:false,
 vertexShader:`
attribute float aSkyLight;
varying vec3 vWorldPos;
varying float vSkyLight;
void main() {
 vSkyLight = aSkyLight;
 vec4 worldPosition = modelMatrix * vec4(position, 1.0);
 vWorldPos = worldPosition.xyz;
 gl_Position = projectionMatrix * viewMatrix * worldPosition;
}
`,
 fragmentShader:`
${caveCutHelpers}
${lightAtlasHelpers}
uniform vec3 uOutlineColor;
uniform vec3 uPlayerLightPos;
uniform float uPlayerLightIntensity;
uniform vec3 uFogColor;
uniform float uFogStart;
uniform float uFogEnd;
varying vec3 vWorldPos;
varying float vSkyLight;
void main() {
 if (isOutsideCaveSlice(vWorldPos, vec3(0.0, 1.0, 0.0)) || isCameraSideOccluded(vWorldPos, vec3(0.0, 1.0, 0.0), true)) {
  discard;
 }
 float lightAmt = vSkyLight;
 if (uPlayerLightIntensity > 0.001) {
  float distSq = dot(uPlayerLightPos - vWorldPos, uPlayerLightPos - vWorldPos);
  if (distSq < 144.0) {
   vec2 vis = sampleLightAtlas(vWorldPos + vec3(0.0, 0.12, 0.0));
   float occ = max(vis.r, vis.g * 0.55);
   if (occ > 0.001) {
    float dist = sqrt(max(distSq, 0.0001));
    float fade = clamp(1.0 - dist / 12.0, 0.0, 1.0);
    lightAmt += occ * uPlayerLightIntensity * fade * fade / (1.0 + distSq * 0.16);
   }
  }
 }
 if (lightAmt <= 0.008) {
  if (length(vWorldPos - uPlayerCenter) > 3.2) discard;
  gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
  #include <colorspace_fragment>
  return;
 }
 vec3 outCol = uOutlineColor * clamp(lightAmt, 0.0, 1.0);
 vec2 fd = vWorldPos.xz - uPlayerCenter.xz;
 float fDist = length(fd);
 if (fDist > uFogStart) {
  float f = clamp((fDist - uFogStart) / max(uFogEnd - uFogStart, 0.001), 0.0, 1.0);
  f = f * f * (3.0 - 2.0 * f);
  outCol = mix(outCol, uFogColor, f);
 }
 gl_FragColor = vec4(outCol, 1.0);
 #include <colorspace_fragment>
}
`
});
terrainOutlineMat.uniforms=miningUniforms;
const CH=16,MIN_Y=-64,MAX=128,loaded=new Map(),edits=new Map(),editsByChunk=new Map(),editsByColumn=new Map(),columnEditTops=new Map(),ray=new THREE.Raycaster();ray.far=4;
// Reuse recently unloaded chunk meshes to avoid regenerating terrain when revisiting it.
const reusableChunkMeshes=new Map();
const STREAM_STEP=Math.max(4,Math.floor(settings.streamStep||12));let streamSampleX=0,streamSampleZ=0,streamDirectionX=0,streamDirectionZ=0;
const ISO_YAW=Math.PI/4;let yaw=ISO_YAW,fly=false,grounded=false,vy=0,selected=null,settingsOpen=false,lastScaleCheck=0;

// FOV changes the perspective viewing frustum only; the camera/player distance and framing stay matched.
function applyFov(){
 const halfHeight=DEFAULT_HALF_HEIGHT*Math.tan(settings.cameraFov*Math.PI/360)/Math.tan(55*Math.PI/360);
 const targetDist=Math.max(cameraDistance,1);
 isoCamera.fov=Math.max(1,Math.min(120,2*Math.atan(halfHeight/targetDist)*180/Math.PI));
 isoCamera.aspect=innerWidth/Math.max(innerHeight,1);
 isoCamera.updateProjectionMatrix();
}
const player=new THREE.Vector3(0,35,0),keys={};
const PLAYER_RADIUS=.16,PLAYER_BOTTOM=1.25,PLAYER_TOP=.25;
const groundProbeOffsets=[[0,0],[-1,-1],[-1,1],[1,-1],[1,1]];
let groundProbeDirty=true,groundProbeSignature='',cachedGroundTop=MIN_Y;
const avatar=new THREE.Group();
const shadow=new THREE.Mesh(new THREE.CircleGeometry(.62,20),new THREE.MeshBasicMaterial({color:0x172316,transparent:true,opacity:.34,depthWrite:false,side:THREE.DoubleSide}));
shadow.rotation.x=-Math.PI/2;shadow.renderOrder=1;worldRoot.add(shadow);
let playerModel=null,playerFacingYaw=cameraYaw,playerTargetFacingYaw=cameraYaw,playerMoveSpeed=0;
worldRoot.add(avatar);
loadPlayerModel().then(model=>{
 playerModel=model;
 avatar.add(model.group);
}).catch(err=>{
 console.error('Failed to load player.zip 3D model:',err);
});
const stats=document.querySelector('#stats'),msg=document.querySelector('#msg');
function key(x,y,z){return x+','+y+','+z}
let worldEditVersion=0;
function setBlockEdit(x,y,z,value){
 const k=key(x,y,z),chunk=chunkId(x,z),column=x+','+z;
 edits.set(k,value);worldEditVersion++;
 let chunkKeys=editsByChunk.get(chunk);if(!chunkKeys){chunkKeys=new Set();editsByChunk.set(chunk,chunkKeys)}chunkKeys.add(k);
 let columnKeys=editsByColumn.get(column);if(!columnKeys){columnKeys=new Set();editsByColumn.set(column,columnKeys)}columnKeys.add(k);
}
function refreshEditedColumnTop(x,z){
 groundProbeDirty=true;
 let top=MIN_Y-1;const columnKeys=editsByColumn.get(x+','+z);
 if(columnKeys)for(const k of columnKeys){const v=edits.get(k);if(!v)continue;const y=Number(k.split(',')[1]);top=Math.max(top,y)}
 const id=x+','+z;if(top>=MIN_Y)columnEditTops.set(id,top);else columnEditTops.delete(id);
}
function block(x,y,z){if(y<MIN_Y)return null;let k=key(x,y,z);if(edits.has(k))return edits.get(k);let h=height(x,z);if(y>h)return null;if(y===h)return biome(x,z,h)==='sand'?'sand':'grass';if(y>h-4)return biome(x,z,h)==='sand'?'sand':'dirt';return 'stone'}
const colors={grass:new THREE.Color(0x69c94b),dirt:new THREE.Color(0x8b4b32),stone:new THREE.Color(0x858b8d),sand:new THREE.Color(0xd8c080),water:new THREE.Color(0x398fbd)};
const faces=[
{d:[1,0,0],v:[[1,0,0],[1,1,0],[1,1,1],[1,0,1]]},{d:[-1,0,0],v:[[0,0,1],[0,1,1],[0,1,0],[0,0,0]]},
{d:[0,1,0],v:[[0,1,1],[1,1,1],[1,1,0],[0,1,0]]},{d:[0,-1,0],v:[[0,0,0],[1,0,0],[1,0,1],[0,0,1]]},
{d:[0,0,1],v:[[1,0,1],[1,1,1],[0,1,1],[0,0,1]]},{d:[0,0,-1],v:[[0,0,0],[0,1,0],[1,1,0],[1,0,0]]}];
function buildFastTerrainChunk(cx,cz){
 const x0=cx*CH,z0=cz*CH,heights=new Int16Array((CH+2)*(CH+2)),idx=(x,z)=>(x+1)*(CH+2)+(z+1);
 // Edited voxels use the full voxel mesher; untouched procedural terrain uses exposed surfaces only.
 for(let ecx=cx-1;ecx<=cx+1;ecx++)for(let ecz=cz-1;ecz<=cz+1;ecz++){
  const editKeys=editsByChunk.get(ecx+','+ecz);if(!editKeys)continue;
  for(const k of editKeys){const p=k.split(',').map(Number);if(p[0]>=x0-1&&p[0]<=x0+CH&&p[2]>=z0-1&&p[2]<=z0+CH)return null}
 }
 for(let x=-1;x<=CH;x++)for(let z=-1;z<=CH;z++)heights[idx(x,z)]=height(x0+x,z0+z);
 const positions=[],normals=[],cols=[],indices=[],edgePositions=[];let count=0;
 const addQuad=(points,n,color,shade)=>{
  for(const p of points){positions.push(p[0],p[1],p[2]);normals.push(n[0],n[1],n[2]);cols.push(color.r*shade,color.g*shade,color.b*shade)}
  indices.push(count,count+1,count+2,count,count+2,count+3);count+=4;
 };
 const addSide=(points,n,shade,lower,top)=>{
  const stoneTop=top-3;
  if(lower<stoneTop)addQuad(points(lower,stoneTop),n,colors.stone,shade);
  const dirtStart=Math.max(lower,stoneTop);
  if(dirtStart<top+.75)addQuad(points(dirtStart,top+.75),n,colors.dirt,shade);
  addQuad(points(top+.75,top+1),n,colors.grass,shade);
 };
 const edgeWidth=settings.outlineWidth,edgeY=.004;
 const addEdge=(x1,z1,x2,z2,y)=>{
  const dx=x2-x1,dz=z2-z1,len=Math.hypot(dx,dz);if(!len)return;
  const ox=-dz/len*edgeWidth*.5,oz=dx/len*edgeWidth*.5;
  edgePositions.push(x1+ox,y,z1+oz,x2+ox,y,z2+oz,x2-ox,y,z2-oz,x1-ox,y,z1-oz);
 };
 // Greedy-merge coplanar grass top faces. Adjacent cells at the same height
 // become one rectangle instead of four vertices per cell, with identical
 // surface colour, height and silhouette.
 const topUsed=new Uint8Array(CH*CH);
 for(let x=0;x<CH;x++)for(let z=0;z<CH;z++){
  const cell=x*CH+z;if(topUsed[cell])continue;
  const h=heights[idx(x,z)];let width=1,depth=1;
  while(z+depth<CH&&!topUsed[x*CH+z+depth]&&heights[idx(x,z+depth)]===h)depth++;
  let extend=true;
  while(x+width<CH&&extend){
   for(let dz=0;dz<depth;dz++)if(topUsed[(x+width)*CH+z+dz]||heights[idx(x+width,z+dz)]!==h){extend=false;break}
   if(extend)width++;
  }
  for(let dx=0;dx<width;dx++)for(let dz=0;dz<depth;dz++)topUsed[(x+dx)*CH+z+dz]=1;
  const wx=x0+x,wz=z0+z,top=h+1;
  addQuad([[wx,top,wz+depth],[wx+width,top,wz+depth],[wx+width,top,wz],[wx,top,wz]],[0,1,0],colors.grass,1.13);
 }
 for(let x=0;x<CH;x++)for(let z=0;z<CH;z++){
  const wx=x0+x,wz=z0+z,h=heights[idx(x,z)],top=h+1;
  const east=heights[idx(x+1,z)],west=heights[idx(x-1,z)],south=heights[idx(x,z+1)],north=heights[idx(x,z-1)];
  if(h>east)addSide((lo,hi)=>[[wx+1,lo,wz],[wx+1,hi,wz],[wx+1,hi,wz+1],[wx+1,lo,wz+1]],[1,0,0],.83,east+1,h);
  if(h>west)addSide((lo,hi)=>[[wx,lo,wz+1],[wx,hi,wz+1],[wx,hi,wz],[wx,lo,wz]],[ -1,0,0],.83,west+1,h);
  if(h>south)addSide((lo,hi)=>[[wx+1,lo,wz+1],[wx+1,hi,wz+1],[wx,hi,wz+1],[wx,lo,wz+1]],[0,0,1],.92,south+1,h);
  if(h>north)addSide((lo,hi)=>[[wx,lo,wz],[wx,hi,wz],[wx+1,hi,wz],[wx+1,lo,wz]],[0,0,-1],.92,north+1,h);
  const y=top+edgeY;
  if(h>east)addEdge(wx+1,wz,wx+1,wz+1,y);
  if(h>west)addEdge(wx,wz,wx,wz+1,y);
  if(h>south)addEdge(wx,wz+1,wx+1,wz+1,y);
  if(h>north)addEdge(wx,wz,wx+1,wz,y);
 }
 const skyArr=new Float32Array(positions.length/3);skyArr.fill(1);
 const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));g.setAttribute('normal',new THREE.Float32BufferAttribute(normals,3));g.setAttribute('color',new THREE.Float32BufferAttribute(cols,3));g.setAttribute('aSkyLight',new THREE.BufferAttribute(skyArr,1));g.setIndex(indices);g.computeBoundingSphere();g.computeBoundingBox();
 const mesh=new THREE.Mesh(g,mat);mesh.frustumCulled=true;mesh.receiveShadow=false;mesh.castShadow=false;mesh.userData.chunk=[cx,cz];
 if(edgePositions.length){
  const ep=[],ei=[];for(let i=0;i<edgePositions.length;i+=12){const base=ep.length/3;for(let j=0;j<12;j+=3)ep.push(edgePositions[i+j],edgePositions[i+j+1],edgePositions[i+j+2]);ei.push(base,base+1,base+2,base,base+2,base+3)}
  const edgeSky=new Float32Array(ep.length/3);edgeSky.fill(1);
  const eg=new THREE.BufferGeometry();eg.setAttribute('position',new THREE.Float32BufferAttribute(ep,3));eg.setAttribute('aSkyLight',new THREE.BufferAttribute(edgeSky,1));eg.setIndex(ei);eg.computeBoundingSphere();eg.computeBoundingBox();
  const outline=new THREE.Mesh(eg,terrainOutlineMat);outline.frustumCulled=true;outline.renderOrder=3;mesh.add(outline);
 }
 return mesh;
}
function build(cx,cz){
 const fastMesh=buildFastTerrainChunk(cx,cz);if(fastMesh)return fastMesh;
const x0=cx*CH,z0=cz*CH,hs=new Int16Array((CH+2)*(CH+2)),bs=new Uint8Array((CH+2)*(CH+2)),facesByDir=faces.map(()=>new Map());
const idx=(x,z)=>(x+1)*(CH+2)+(z+1);
for(let x=-1;x<=CH;x++)for(let z=-1;z<=CH;z++){let wx=x0+x,wz=z0+z,h=height(wx,wz);hs[idx(x,z)]=h;bs[idx(x,z)]=biome(wx,wz,h)==='sand'?1:0}
const typeAt=(x,y,z)=>{const k=key(x,y,z);if(edits.has(k))return edits.get(k);let lx=x-x0,lz=z-z0;if(lx>=-1&&lx<=CH&&lz>=-1&&lz<=CH){let i=idx(lx,lz),h=hs[i];if(y<MIN_Y||y>h)return null;if(y===h)return bs[i]?'sand':'grass';if(y>h-4)return bs[i]?'sand':'dirt';return 'stone'}return block(x,y,z)};
const editTops=new Map(),editedCandidateYs=new Map();
// Include edits from adjacent chunks when building this chunk's candidate
// voxels. A mined voxel on a chunk edge exposes a face in the neighbouring
// chunk too; considering only this chunk's edit list omitted that face.
for(let ecx=cx-1;ecx<=cx+1;ecx++)for(let ecz=cz-1;ecz<=cz+1;ecz++){
 const editKeys=editsByChunk.get(ecx+','+ecz);if(!editKeys)continue;
 for(const k of editKeys){
  const [ex,ey,ez]=k.split(',').map(Number),value=edits.get(k),col=ex+','+ez;
  if(ecx===cx&&ecz===cz&&value)editTops.set(col,Math.max(editTops.get(col)??(MIN_Y-1),ey));
  // A changed voxel can expose itself and the six immediately adjacent voxels.
  for(const [dx,dz,dy] of [[0,0,0],[0,0,-1],[0,0,1],[-1,0,0],[1,0,0],[0,-1,0],[0,1,0]]){
   const wx=ex+dx,wz=ez+dz,y=ey+dy;
   if(wx<x0||wx>=x0+CH||wz<z0||wz>=z0+CH)continue;
   const candidateColumn=wx+','+wz;let ys=editedCandidateYs.get(candidateColumn);
   if(!ys){ys=new Set();editedCandidateYs.set(candidateColumn,ys)}
   ys.add(y);
  }
 }
}
const blocks=[];
const hasExposedNeighbor=(x,y,z)=>{
 if(typeAt(x,y,z)===null)return true;
 const ncx=Math.floor(x/CH),ncz=Math.floor(z/CH);
 return (ncx!==cx||ncz!==cz)&&!loaded.has(ncx+','+ncz);
};
for(let x=0;x<CH;x++)for(let z=0;z<CH;z++){
 const wx=x0+x,wz=z0+z,baseH=hs[idx(x,z)],h=Math.max(baseH,editTops.get(wx+','+wz)??-1);
 // Always include the original procedural ground surface as well as any edited top.
  // Without baseH, placing a block above the ground raises h and drops the real
  // grass top from the candidate set, leaving sky-visible holes around builds.
  const candidates=new Set([MIN_Y,baseH,h]);
 // Only voxels above a lower neighbouring column can have exposed vertical terrain faces.
 for(const nh of [hs[idx(x+1,z)],hs[idx(x-1,z)],hs[idx(x,z+1)],hs[idx(x,z-1)]]){
  for(let y=Math.max(MIN_Y,nh+1);y<=h;y++)candidates.add(y);
 }
 // Preserve the existing exposed wall on borders whose adjacent chunk is not resident.
 if(x===0&&!loaded.has((cx-1)+','+cz)||x===CH-1&&!loaded.has((cx+1)+','+cz)||z===0&&!loaded.has(cx+','+(cz-1))||z===CH-1&&!loaded.has(cx+','+(cz+1))){
  for(let y=MIN_Y;y<=h;y++)candidates.add(y);
 }
 const editedYs=editedCandidateYs.get(wx+','+wz);
 if(editedYs)for(const y of editedYs)if(y>=MIN_Y&&y<=MAX)candidates.add(y);
 for(const y of candidates){
  const type=typeAt(wx,y,wz);if(!type)continue;
  if((y>MIN_Y&&typeAt(wx,y-1,wz)===null)||typeAt(wx,y+1,wz)===null||
     hasExposedNeighbor(wx+1,y,wz)||hasExposedNeighbor(wx-1,y,wz)||
     hasExposedNeighbor(wx,y,wz+1)||hasExposedNeighbor(wx,y,wz-1)){
   blocks.push([wx,y,wz,type]);
  }
 }
}
const SKY_FALLOFF=[1,.72,.48,.28,.14,.06,.02,0];
const MAX_SKY_DEPTH=6;
const airSkyCache=new Map();
const isSkyOpenAt=(x,y,z)=>{
 const top=Math.max(height(x,z),columnEditTops.get(x+','+z)??(MIN_Y-1));
 if(y>top)return true;
 if(!editsByColumn.has(x+','+z))return false;
 for(let cy=y;cy<=top;cy++){if(typeAt(x,cy,z)!==null)return false}
 return true;
};
const getAirSkyLight=(ax,ay,az)=>{
 const ck=key(ax,ay,az);
 if(airSkyCache.has(ck))return airSkyCache.get(ck);
 if(typeAt(ax,ay,az)!==null){airSkyCache.set(ck,0);return 0}
 if(isSkyOpenAt(ax,ay,az)){airSkyCache.set(ck,1);return 1}
 // Local 6-neighbor BFS through air voxels so enclosed caves fade naturally to pitch black.
 const visited=new Set([ck]);
 const queue=[[ax,ay,az,0]];
 let qi=0,best=0;
 while(qi<queue.length&&qi<140){
  const [qx,qy,qz,d]=queue[qi++];
  if(d>=MAX_SKY_DEPTH)continue;
  const nd=d+1;
  for(const [ox,oy,oz] of [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]]){
   const nx=qx+ox,ny=qy+oy,nz=qz+oz;
   if(ny<MIN_Y||ny>MAX+1)continue;
   const nk=key(nx,ny,nz);
   if(visited.has(nk))continue;
   if(typeAt(nx,ny,nz)!==null)continue;
   visited.add(nk);
   if(isSkyOpenAt(nx,ny,nz)){
    const val=SKY_FALLOFF[nd]??0;
    if(val>best)best=val;
    qi=queue.length;
    break;
   }
   queue.push([nx,ny,nz,nd]);
  }
 }
 airSkyCache.set(ck,best);
 return best;
};
const positions=[],normals=[],cols=[],skyLights=[],indices=[];let count=0;
for(let fi=0;fi<faces.length;fi++){
const f=faces[fi];
// Build exposed top surfaces directly from the authoritative voxel data.
// This avoids top-face omissions in the greedy side-face mask after block edits.
if(fi===2){
 for(const [x,y,z,type] of blocks){
  if(typeAt(x,y+1,z)!==null)continue;
  const color=colors[type];
  const sl=getAirSkyLight(x,y+1,z);
  for(const vertex of f.v){
   positions.push(x+vertex[0],y+vertex[1],z+vertex[2]);
   normals.push(0,1,0);
   cols.push(color.r*1.13,color.g*1.13,color.b*1.13);
   skyLights.push(sl);
  }
  indices.push(count,count+1,count+2,count,count+2,count+3);count+=4;
 }
 continue;
}
const n=f.d,v0=f.v[0],u=[f.v[1][0]-v0[0],f.v[1][1]-v0[1],f.v[1][2]-v0[2]],v=[f.v[3][0]-v0[0],f.v[3][1]-v0[1],f.v[3][2]-v0[2]];
const na=n.findIndex(q=>q!==0),ua=u.findIndex(q=>q!==0),va=v.findIndex(q=>q!==0),ns=n[na],us=u[ua],vs=v[va],planes=facesByDir[fi];
for(const [x,y,z,type] of blocks){const c=[x,y,z],neighbor=[x+n[0],y+n[1],z+n[2]];// Decide face visibility from voxel data only, never from neighbour load order.
// This prevents both chunks from omitting a shared face after streaming/unloading.
if(fi===3&&y<=MIN_Y)continue;
const neighborExists=typeAt(...neighbor)!==null;
const neighborCX=Math.floor(neighbor[0]/CH),neighborCZ=Math.floor(neighbor[2]/CH);
const crossesChunk=neighborCX!==cx||neighborCZ!==cz;
// A chunk must not cull a border face against voxel data from a neighbour
// that is not resident in the scene; otherwise streamed terrain can look cut away.
if(neighborExists&&(!crossesChunk||loaded.has(neighborCX+','+neighborCZ)))continue;
const plane=c[na]+(ns>0?1:0),iu=us*c[ua],iv=vs*c[va];let entry=planes.get(plane);if(!entry){entry={mask:new Map(),minU:Infinity,maxU:-Infinity,minV:Infinity,maxV:-Infinity};planes.set(plane,entry)}entry.minU=Math.min(entry.minU,iu);entry.maxU=Math.max(entry.maxU,iu);entry.minV=Math.min(entry.minV,iv);entry.maxV=Math.max(entry.maxV,iv);entry.mask.set(iu+','+iv,type)}
for(const [plane,entry] of planes){const {mask,minU,maxU,minV,maxV}=entry;for(let iu=minU;iu<=maxU;iu++)for(let iv=minV;iv<=maxV;iv++){const cell=iu+','+iv,type=mask.get(cell);if(!type)continue;let width=1;while(iu+width<=maxU&&mask.get((iu+width)+','+iv)===type)width++;let height=1,ok=true;while(iv+height<=maxV&&ok){for(let q=0;q<width;q++)if(mask.get((iu+q)+','+(iv+height))!==type){ok=false;break}if(ok)height++}// Keep side faces and cave ceilings 1x1 so per-block lighting gradients and grass side bands stay exact.
if(n[1]===0||n[1]===-1){width=1;height=1}
for(let a=0;a<width;a++)for(let b=0;b<height;b++)mask.delete((iu+a)+','+(iv+b));
const c=[0,0,0];c[na]=plane-(ns>0?1:0);c[ua]=us*iu;c[va]=vs*iv;const base=[c[0]+v0[0],c[1]+v0[1],c[2]+v0[2]],p0=base,p1=[base[0]+u[0]*width,base[1]+u[1]*width,base[2]+u[2]*width],p3=[base[0]+v[0]*height,base[1]+v[1]*height,base[2]+v[2]*height],p2=[p1[0]+v[0]*height,p1[1]+v[1]*height,p1[2]+v[2]*height];
const shade=n[1]===1?1.13:n[1]===-1?.65:n[0]!==0?.83:.92,color=colors[type];
const sl=getAirSkyLight(c[0]+n[0],c[1]+n[1],c[2]+n[2]);
const grassSide=type==='grass'&&n[1]===0,sideSoil=colors.dirt;
const quad=[p0,p1,p2,p3];
function addFlatQuad(points,faceColor){
 for(const p of points){positions.push(...p);normals.push(...n);cols.push(faceColor.r*shade,faceColor.g*shade,faceColor.b*shade);skyLights.push(sl)}
 indices.push(count,count+1,count+2,count,count+2,count+3);count+=4;
}
if(grassSide){
 // Exact 16px side tile: the upper 4/16 (0.25 world units) is solid grass green.
 const topY=Math.max(...quad.map(p=>p[1])),cutY=topY-.25;
 const verticalOnU=Math.abs(p1[1]-p0[1])>Math.abs(p3[1]-p0[1]);
 const lowA=verticalOnU?p0:p0,lowB=verticalOnU?p3:p1;
 const highA=verticalOnU?p1:p3,highB=verticalOnU?p2:p2;
 const tA=(cutY-lowA[1])/(highA[1]-lowA[1]),tB=(cutY-lowB[1])/(highB[1]-lowB[1]);
 const mix=(a,b,t)=>a.map((v,k)=>v+(b[k]-v)*t);
 const midA=mix(lowA,highA,Math.max(0,Math.min(1,tA))),midB=mix(lowB,highB,Math.max(0,Math.min(1,tB)));
 if(verticalOnU){
  // Preserve the original face winding so the split side bands remain visible.
  addFlatQuad([p0,midA,midB,p3],sideSoil);
  addFlatQuad([midA,p1,p2,midB],colors.grass);
 }else{
  addFlatQuad([p0,p1,midB,midA],sideSoil);
  addFlatQuad([midA,midB,p2,p3],colors.grass);
 }
}else addFlatQuad(quad,color);
}}}
const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(positions,3));g.setAttribute('normal',new THREE.Float32BufferAttribute(normals,3));g.setAttribute('color',new THREE.Float32BufferAttribute(cols,3));g.setAttribute('aSkyLight',new THREE.Float32BufferAttribute(skyLights,1));g.setIndex(indices);g.computeBoundingSphere();g.computeBoundingBox();const mesh=new THREE.Mesh(g,mat);// Use computed geometry bounds to skip off-screen chunks during rendering.
mesh.frustumCulled=true;mesh.receiveShadow=false;mesh.castShadow=false;mesh.userData.chunk=[cx,cz];
mesh.userData.edgeSkirts={};

// Thin .02-unit black outlines only where the top height changes; avoid a grid on flat terrain.
const edgePositions=[],edgeSkyValues=[];
const edgeWidth=settings.outlineWidth,edgeY=.004;
const topByColumn=new Map();
for(const [wx,wy,wz] of blocks){const k=wx+','+wz;topByColumn.set(k,Math.max(topByColumn.get(k)??-Infinity,wy))}
function addTopEdge(x1,z1,x2,z2,y,sl){
 const dx=x2-x1,dz=z2-z1,len=Math.hypot(dx,dz);if(!len)return;
 const ox=-dz/len*edgeWidth*.5,oz=dx/len*edgeWidth*.5;
 edgePositions.push(x1+ox,y,z1+oz,x2+ox,y,z2+oz,x2-ox,y,z2-oz,x1-ox,y,z1-oz);
 edgeSkyValues.push(sl,sl,sl,sl);
}
function actualColumnTop(wx,wz){
 let top=Math.max(height(wx,wz),editTops.get(wx+','+wz)??-1);
 while(top>=0&&!typeAt(wx,top,wz))top--;
 return top;
}
for(const [wx,wy,wz] of blocks){
 if(topByColumn.get(wx+','+wz)!==wy)continue;
 const y=wy+1+edgeY,sl=getAirSkyLight(wx,wy+1,wz);
 const east=topByColumn.get((wx+1)+','+wz)??actualColumnTop(wx+1,wz);
 const west=topByColumn.get((wx-1)+','+wz)??actualColumnTop(wx-1,wz);
 const south=topByColumn.get(wx+','+(wz+1))??actualColumnTop(wx,wz+1);
 const north=topByColumn.get(wx+','+(wz-1))??actualColumnTop(wx,wz-1);
 // Draw each height-change edge once, from the higher column only.
 if(wy>east)addTopEdge(wx+1,wz,wx+1,wz+1,y,sl);
 if(wy>west)addTopEdge(wx,wz,wx,wz+1,y,sl);
 if(wy>south)addTopEdge(wx,wz+1,wx+1,wz+1,y,sl);
 if(wy>north)addTopEdge(wx,wz,wx+1,wz,y,sl);
}
if(edgePositions.length){
 const ep=[],ei=[];for(let i=0;i<edgePositions.length;i+=12){const base=ep.length/3;for(let j=0;j<12;j+=3)ep.push(edgePositions[i+j],edgePositions[i+j+1],edgePositions[i+j+2]);ei.push(base,base+1,base+2,base,base+2,base+3)}
 const eg=new THREE.BufferGeometry();eg.setAttribute('position',new THREE.Float32BufferAttribute(ep,3));eg.setAttribute('aSkyLight',new THREE.Float32BufferAttribute(edgeSkyValues,1));eg.setIndex(ei);eg.computeBoundingSphere();eg.computeBoundingBox();
 const outline=new THREE.Mesh(eg,terrainOutlineMat);
 outline.frustumCulled=true;outline.renderOrder=3;mesh.add(outline);
}
// Chunk boundaries are rendered by the voxel mesher; no oversized skirt geometry.
return mesh
}
function chunkId(x,z){return Math.floor(x/CH)+','+Math.floor(z/CH)}
function refreshLoadedChunkNeighbors(removedChunks){
 // Queue border remeshes instead of rebuilding neighbours synchronously during
 // chunk-unload processing. This prevents a single update from generating a
 // burst of expensive meshes and keeps the old visible mesh until replacement.
 const affected=new Set();
 for(const [cx,cz] of removedChunks){
  for(const [dx,dz] of [[-1,0],[1,0],[0,-1],[0,1]]){
   const id=(cx+dx)+','+(cz+dz);
   if(loaded.has(id))affected.add(id);
  }
 }
 for(const id of affected){
  if(editRebuildQueued.has(id))continue;
  const [cx,cz]=id.split(',').map(Number);
  editRebuildQueued.add(id);
  editRebuildQueue.push({cx,cz,id});
 }
 if(affected.size)scheduleEditRebuilds();
}
const chunkQueue=[],queued=new Set(),wantedChunks=new Set(),frameChunks=new Set(),playerCoreChunks=new Set();
const chunkFrustum=new THREE.Frustum(),chunkViewProjection=new THREE.Matrix4();
const chunkBox=new THREE.Box3(),chunkCorner=new THREE.Vector3();
const chunkRayOrigin=new THREE.Vector3(),chunkRayDirection=new THREE.Vector3();
let lastChunkRefresh=0,lastChunkCameraYaw=NaN,lastChunkCameraPitch=NaN,lastChunkPlayerCX=NaN,lastChunkPlayerCZ=NaN,lastChunkRenderDist=NaN;
function updateFogRange(){
 const renderDist=Math.max(4,Math.min(26,Math.round(Number(settings.renderDistance)||16)));
 const maxBlocks=renderDist*CH;
 const fogEnd=Math.max(CH*2.5,maxBlocks-CH*2.0);
 const fogStart=Math.max(CH*1.0,fogEnd*0.50);
 miningUniforms.uFogStart.value=fogStart;
 miningUniforms.uFogEnd.value=fogEnd;
}
updateFogRange();
function updateChunks(now=performance.now(),force=false){
 const renderDist=Math.max(4,Math.min(26,Math.round(Number(settings.renderDistance)||16)));
 const pcx=Math.floor(player.x/CH),pcz=Math.floor(player.z/CH);
 const cameraTurned=Math.abs(cameraYaw-lastChunkCameraYaw)>.04||Math.abs(cameraPitch-lastChunkCameraPitch)>.04;
 const playerMovedChunk=pcx!==lastChunkPlayerCX||pcz!==lastChunkPlayerCZ;
 const renderChanged=renderDist!==lastChunkRenderDist;
 if(!force&&!playerMovedChunk&&!cameraTurned&&!renderChanged)return;
 if(!force&&now-lastChunkRefresh<(cameraTurned?55:80))return;
 lastChunkRefresh=now;lastChunkCameraYaw=cameraYaw;lastChunkCameraPitch=cameraPitch;lastChunkPlayerCX=pcx;lastChunkPlayerCZ=pcz;lastChunkRenderDist=renderDist;
 if(renderChanged)updateFogRange();
 camera.updateMatrixWorld();
 camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
 chunkViewProjection.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
 chunkFrustum.setFromProjectionMatrix(chunkViewProjection);
 let scanRadius=12;
 if(camera.isPerspectiveCamera){
  const halfH=Math.tan(camera.fov*Math.PI/360)*cameraDistance/Math.max(camera.zoom,.001);
  const halfW=halfH*Math.max(camera.aspect,.1);
  const groundHalfH=halfH/Math.max(Math.abs(Math.sin(cameraPitch)),.18);
  const orbitReach=Math.abs(cameraDistance*Math.cos(cameraPitch));
  scanRadius=Math.min(26,Math.max(9,Math.ceil((1.8*(halfW+groundHalfH)+orbitReach)/CH)+4));
 }else if(camera.isOrthographicCamera){
  const halfW=Math.abs(camera.right-camera.left)/(2*Math.max(camera.zoom,.001));
  const halfH=Math.abs(camera.top-camera.bottom)/(2*Math.max(camera.zoom,.001));
  const groundHalfH=halfH/Math.max(Math.abs(Math.sin(cameraPitch)),.18);
  const orbitReach=Math.abs(cameraDistance*Math.cos(cameraPitch));
  scanRadius=Math.min(26,Math.max(9,Math.ceil((1.8*(halfW+groundHalfH)+orbitReach)/CH)+4));
 }
 scanRadius=Math.min(scanRadius,renderDist);
 const maxChunkRadiusSq=(renderDist*CH+.5*CH)*(renderDist*CH+.5*CH);
 const scanCX=pcx,scanCZ=pcz;
 frameChunks.clear();
 for(let cx=scanCX-scanRadius;cx<=scanCX+scanRadius;cx++){
  const cdx=(cx*CH+CH*.5)-player.x;
  const cdxSq=cdx*cdx;
  if(cdxSq>maxChunkRadiusSq)continue;
  for(let cz=scanCZ-scanRadius;cz<=scanCZ+scanRadius;cz++){
   const cdz=(cz*CH+CH*.5)-player.z;
   if(cdxSq+cdz*cdz>maxChunkRadiusSq)continue;
   chunkBox.min.set((cx*CH-CH*.5),MIN_Y-1,(cz*CH-CH*.5));
   chunkBox.max.set(((cx+1)*CH+CH*.5),(MAX+2),((cz+1)*CH+CH*.5));
   if(chunkFrustum.intersectsBox(chunkBox))frameChunks.add(cx+','+cz);
  }
 }
 // Track recent movement and prefetch ahead of player motion.
 const moveDX=player.x-streamSampleX,moveDZ=player.z-streamSampleZ;
 if(moveDX*moveDX+moveDZ*moveDZ>=.04){const inv=1/Math.hypot(moveDX,moveDZ);streamDirectionX=moveDX*inv;streamDirectionZ=moveDZ*inv;streamSampleX=player.x;streamSampleZ=player.z;}
 // Always keep a tight player-centered core resident so rapid D-pad turns never reveal unloaded edges beside the player.
 playerCoreChunks.clear();
 const coreRadius=Math.min(4,Math.max(2,renderDist-1));
 for(let dx=-coreRadius;dx<=coreRadius;dx++)for(let dz=-coreRadius;dz<=coreRadius;dz++)playerCoreChunks.add((pcx+dx)+','+(pcz+dz));
 wantedChunks.clear();
 const candidates=new Map();
 const addCandidate=(id,priority,ignoreCap=false)=>{
  const old=candidates.get(id);
  if(old&&priority>=old.priority)return;
  const sep=id.indexOf(',');
  const cx=Number(id.slice(0,sep)),cz=Number(id.slice(sep+1));
  const dx=(cx*CH+CH*.5)-player.x,dz=(cz*CH+CH*.5)-player.z;
  const distSq=dx*dx+dz*dz;
  if(!ignoreCap&&distSq>maxChunkRadiusSq)return;
  candidates.set(id,{id,priority,distance:distSq});
 };
 for(const id of playerCoreChunks)addCandidate(id,0,true);
 for(const id of frameChunks)addCandidate(id,1);
 // Keep a lightweight 1-chunk halo outside visible chunks (within render distance) for smooth rotation.
 for(const id of frameChunks){
  const sep=id.indexOf(',');
  const cx=Number(id.slice(0,sep)),cz=Number(id.slice(sep+1));
  for(let dx=-1;dx<=1;dx++)for(let dz=-1;dz<=1;dz++){
   if(dx||dz)addCandidate((cx+dx)+','+(cz+dz),2);
  }
 }
 // Also prefetch in the target yaw direction while turning rapidly with D-pad Left/Right.
 const turnDirX=-Math.sin(cameraTargetYaw),turnDirZ=-Math.cos(cameraTargetYaw);
 const yawCX=Math.floor((player.x+turnDirX*CH*2.5)/CH),yawCZ=Math.floor((player.z+turnDirZ*CH*2.5)/CH);
 for(let dx=-2;dx<=2;dx++)for(let dz=-2;dz<=2;dz++)addCandidate((yawCX+dx)+','+(yawCZ+dz),1.4);
 if(streamDirectionX||streamDirectionZ){
  const aheadCX=Math.floor((player.x+streamDirectionX*STREAM_STEP)/CH),aheadCZ=Math.floor((player.z+streamDirectionZ*STREAM_STEP)/CH);
  for(let dx=-1;dx<=1;dx++)for(let dz=-1;dz<=1;dz++)addCandidate((aheadCX+dx)+','+(aheadCZ+dz),1.3);
 }
 const maxCircleChunks=Math.ceil(Math.PI*(renderDist+1.5)*(renderDist+1.5))+24;
 const residencyLimit=Math.min(900,maxCircleChunks,Math.max(playerCoreChunks.size,frameChunks.size+Math.max(24,Math.ceil(renderDist*6))));
 const bounded=[...candidates.values()].sort((a,b)=>a.priority-b.priority||a.distance-b.distance).slice(0,residencyLimit);
 for(const item of bounded)wantedChunks.add(item.id);
 for(let i=chunkQueue.length-1;i>=0;i--){
  const q=chunkQueue[i];
  if(!wantedChunks.has(q.id)){queued.delete(q.id);chunkQueue.splice(i,1)}
 }
 // Prioritize pending chunks by distance to the PLAYER (not the distant 192-unit camera orbit point) so nearby/side chunks load immediately.
 const pending=[];
 for(const id of wantedChunks)if(!loaded.has(id)&&!queued.has(id)&&!workerQueued.has(id)){
  const sep=id.indexOf(',');
  const cx=Number(id.slice(0,sep)),cz=Number(id.slice(sep+1));
  const dx=(cx*CH+CH*.5)-player.x,dz=(cz*CH+CH*.5)-player.z;
  pending.push({cx,cz,id,priority:dx*dx+dz*dz,frame:frameChunks.has(id),core:playerCoreChunks.has(id)});
 }
 for(const q of pending){chunkQueue.push(q);queued.add(q.id)}
 for(const q of chunkQueue){
  q.frame=frameChunks.has(q.id);q.core=playerCoreChunks.has(q.id);
  const dx=(q.cx*CH+CH*.5)-player.x,dz=(q.cz*CH+CH*.5)-player.z;
  q.priority=dx*dx+dz*dz;
 }
 chunkQueue.sort((a,b)=>(Number(b.core)-Number(a.core))||(Number(b.frame)-Number(a.frame))||(a.priority-b.priority));
 const removedChunks=[];
 for(const [id,m] of loaded){
  if(!wantedChunks.has(id)){
   const [cx,cz]=id.split(',').map(Number);
   cacheChunkMesh(id,m);loaded.delete(id);removedChunks.push([cx,cz]);
  }
 }
 // Neighbour meshes use residency to decide whether a chunk-border face is
 // hidden. Rebuild surviving neighbours after unload so their exposed faces
 // are restored immediately.
 refreshLoadedChunkNeighbors(removedChunks);
}
let lastChunkBuild=0;
const terrainWorkers=[];
const workerQueued=new Set();
const workerJobs=new Map();
const workerJobOwners=new Map();
let nextTerrainWorker=0;
function createTerrainWorker(){
 const worker=new Worker(new URL('./js/terrain-worker.js',import.meta.url),{type:'module'});
 worker.onmessage=({data})=>{
  const id=data.id;
  workerQueued.delete(id);workerJobs.delete(id);workerJobOwners.delete(id);
  if(data.error){
   if(wantedChunks.has(id)&&!loaded.has(id)){
    const [cx,cz]=id.split(',').map(Number),fallback=build(cx,cz);
    showChunkMesh(id,fallback);
    refreshLoadedChunkNeighbors([[cx,cz]]);
   }
   return;
  }
  if(!wantedChunks.has(id)||loaded.has(id))return;
  const cx=data.cx,cz=data.cz;
  if(hasNearbyChunkEdits(cx,cz)){
   const fallback=build(cx,cz);
   showChunkMesh(id,fallback);
   refreshLoadedChunkNeighbors([[cx,cz]]);
   return;
  }
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.BufferAttribute(data.positions,3));
  geometry.setAttribute('normal',new THREE.BufferAttribute(data.normals,3));
  geometry.setAttribute('color',new THREE.BufferAttribute(data.colors,3));
  const skyArr=data.skyLights||new Float32Array(data.positions.length/3).fill(1);
  geometry.setAttribute('aSkyLight',new THREE.BufferAttribute(skyArr,1));
  geometry.setIndex(new THREE.BufferAttribute(data.indices,1));
  geometry.computeBoundingSphere();geometry.computeBoundingBox();
  const mesh=new THREE.Mesh(geometry,mat);
  mesh.frustumCulled=true;mesh.receiveShadow=false;mesh.castShadow=false;mesh.userData.chunk=[cx,cz];
  if(data.edgePositions.length){
   const ep=[],ei=[];
   for(let i=0;i<data.edgePositions.length;i+=12){
    const base=ep.length/3;
    for(let j=0;j<12;j+=3)ep.push(data.edgePositions[i+j],data.edgePositions[i+j+1],data.edgePositions[i+j+2]);
    ei.push(base,base+1,base+2,base,base+2,base+3);
   }
   const edgeSky=data.edgeSkyLights&&data.edgeSkyLights.length===ep.length/3?data.edgeSkyLights:new Float32Array(ep.length/3).fill(1);
   const eg=new THREE.BufferGeometry();
   eg.setAttribute('position',new THREE.Float32BufferAttribute(ep,3));
   eg.setAttribute('aSkyLight',new THREE.BufferAttribute(edgeSky,1));
   eg.setIndex(ei);eg.computeBoundingSphere();eg.computeBoundingBox();
   const outline=new THREE.Mesh(eg,terrainOutlineMat);
   outline.frustumCulled=true;outline.renderOrder=3;mesh.add(outline);
  }
  showChunkMesh(id,mesh);
  refreshLoadedChunkNeighbors([[cx,cz]]);
 };
 worker.onerror=()=>{
  worker.terminate();
  const failedJobs=[];
  for(const [id,owner] of workerJobOwners)if(owner===worker){
   const job=workerJobs.get(id);
   workerQueued.delete(id);workerJobs.delete(id);workerJobOwners.delete(id);
   if(job&&wantedChunks.has(id)&&!loaded.has(id))failedJobs.push(job);
  }
  const index=terrainWorkers.indexOf(worker);
  if(index>=0)terrainWorkers.splice(index,1);
  if(terrainWorkers.length)nextTerrainWorker%=terrainWorkers.length;
  for(const job of failedJobs){chunkQueue.push(job);queued.add(job.id)}
 };
 return worker;
}
try{
 // Two workers allow terrain generation to proceed in parallel without
 // creating an excessive worker count on low-memory mobile devices.
 const workerCount=Math.min(4,Math.max(2,(navigator.hardwareConcurrency||4)>=6?4:2));
 for(let i=0;i<workerCount;i++)terrainWorkers.push(createTerrainWorker());
}catch(error){
 for(const worker of terrainWorkers)worker.terminate();
 terrainWorkers.length=0;
}
function hasNearbyChunkEdits(cx,cz){
 for(let ecx=cx-1;ecx<=cx+1;ecx++)for(let ecz=cz-1;ecz<=cz+1;ecz++){
  if(editsByChunk.has(ecx+','+ecz))return true;
 }
 return false;
}
// Process up to the configured chunk count each frame (maximum 20).
// Keep chunk builds on the fast terrain mesher whenever a chunk has no edits.
function processChunkQueue(){
 if(!chunkQueue.length)return;
 const maxDispatch=terrainWorkers.length?Math.max(1,Math.min(20,Math.floor(Number(settings.chunkSpeed)||20))):1;
 const maxInFlight=terrainWorkers.length?Math.min(32,Math.max(maxDispatch,terrainWorkers.length*6)):0;
 let dispatched=0;
 while(chunkQueue.length&&dispatched<maxDispatch&&(!terrainWorkers.length||workerQueued.size<maxInFlight)){
  let q;
  while(chunkQueue.length&&!q){
   const next=chunkQueue.shift();queued.delete(next.id);
   if(!loaded.has(next.id)&&wantedChunks.has(next.id)&&!workerQueued.has(next.id))q=next;
  }
  if(!q)break;
  let m=reusableChunkMeshes.get(q.id);
  if(m&&m.userData.neighborMask!==chunkNeighborMask(q.cx,q.cz)){
   reusableChunkMeshes.delete(q.id);disposeChunkMesh(m);m=null;
  }else if(m)reusableChunkMeshes.delete(q.id);
  if(m){
   showChunkMesh(q.id,m);
   refreshLoadedChunkNeighbors([[q.cx,q.cz]]);
  }else if(terrainWorkers.length&&!hasNearbyChunkEdits(q.cx,q.cz)){
   const worker=terrainWorkers[nextTerrainWorker++%terrainWorkers.length];
   workerQueued.add(q.id);workerJobs.set(q.id,q);workerJobOwners.set(q.id,worker);
   worker.postMessage({id:q.id,cx:q.cx,cz:q.cz,outlineWidth:settings.outlineWidth});
  }else{
   const fresh=build(q.cx,q.cz);
   showChunkMesh(q.id,fresh);
   refreshLoadedChunkNeighbors([[q.cx,q.cz]]);
  }
  lastChunkBuild=performance.now();dispatched++;
 }
}
function showChunkMesh(id,mesh){
 mesh.visible=true;mesh.renderOrder=0;
 worldRoot.add(mesh);
 loaded.set(id,mesh);
}
function hideChunkMesh(mesh){
 worldRoot.remove(mesh);
}
function disposeChunkMesh(mesh){
 hideChunkMesh(mesh);
 if(mesh.geometry)mesh.geometry.dispose();
 for(const child of mesh.children){if(child.geometry)child.geometry.dispose();if(child.material&&child.material!==terrainOutlineMat){if(Array.isArray(child.material))child.material.forEach(m=>{if(m!==terrainOutlineMat)m.dispose()});else child.material.dispose()}}
}
function chunkNeighborMask(cx,cz){return (loaded.has((cx-1)+','+cz)?1:0)|(loaded.has((cx+1)+','+cz)?2:0)|(loaded.has(cx+','+(cz-1))?4:0)|(loaded.has(cx+','+(cz+1))?8:0)}
function cacheChunkMesh(id,mesh){
 const [cx,cz]=id.split(',').map(Number);mesh.userData.neighborMask=chunkNeighborMask(cx,cz);
 hideChunkMesh(mesh);
 if(reusableChunkMeshes.has(id))disposeChunkMesh(reusableChunkMeshes.get(id));
 reusableChunkMeshes.set(id,mesh);
 while(reusableChunkMeshes.size>Math.max(0,Math.floor(settings.reusableChunkMeshes??8))){
  const oldest=reusableChunkMeshes.keys().next().value;
  const stale=reusableChunkMeshes.get(oldest);reusableChunkMeshes.delete(oldest);disposeChunkMesh(stale);
 }
}
function invalidateCachedChunk(id){const cached=reusableChunkMeshes.get(id);if(!cached)return;reusableChunkMeshes.delete(id);disposeChunkMesh(cached);}
// Mesh edits away from the input/render hot path. Keep the old chunk visible
// until its replacement is ready, and coalesce repeated edits to the same chunk.
const editRebuildQueue=[],editRebuildQueued=new Set();
let editRebuildScheduled=false;
function scheduleEditRebuilds(){
 if(editRebuildScheduled||!editRebuildQueue.length)return;
 editRebuildScheduled=true;
 const run=()=>{
  editRebuildScheduled=false;
  // Serialize expensive edit remeshes behind streaming builds to avoid
  // stacking two full geometry builds into the same frame.
  if(chunkQueue.length||workerQueued.size>1){editRebuildScheduled=true;requestAnimationFrame(run);return;}
  let built=0;
  while(editRebuildQueue.length&&built<1){
   const job=editRebuildQueue.shift();editRebuildQueued.delete(job.id);
   const old=loaded.get(job.id);
   if(old){
    const fresh=build(job.cx,job.cz);
    showChunkMesh(job.id,fresh);disposeChunkMesh(old);
   }else if(!queued.has(job.id)){
    chunkQueue.push({cx:job.cx,cz:job.cz,id:job.id});queued.add(job.id);
   }
   built++;
  }
  if(editRebuildQueue.length)scheduleEditRebuilds();
 };
 // Start on the very next frame instead of waiting for an idle period.
 // Only one affected chunk is rebuilt per frame; the old mesh stays visible until replacement.
 requestAnimationFrame(run);
}
function rebuildAt(x,z){
 const cx=Math.floor(x/CH),cz=Math.floor(z/CH),lx=((x%CH)+CH)%CH,lz=((z%CH)+CH)%CH;
 const affected=[[cx,cz]];
 if(lx===0)affected.push([cx-1,cz]);if(lx===CH-1)affected.push([cx+1,cz]);
 if(lz===0)affected.push([cx,cz-1]);if(lz===CH-1)affected.push([cx,cz+1]);
 for(const [a,b] of affected){
  const id=a+','+b;
  invalidateCachedChunk(id);
  if(editRebuildQueued.has(id))continue;
  editRebuildQueued.add(id);editRebuildQueue.push({cx:a,cz:b,id});
 }
 scheduleEditRebuilds();
}
const mouseNDC=new THREE.Vector2(0,0),rayCandidates=[];
function updateMouseNDC(e){const r=renderer.domElement.getBoundingClientRect();mouseNDC.set(((e.clientX-r.left)/r.width)*2-1,-((e.clientY-r.top)/r.height)*2+1)}
const selection=new THREE.Group();
const faceOutline=new THREE.Group();selection.add(faceOutline);
const selectionMaterial=new THREE.MeshBasicMaterial({color:0x000000,transparent:false,opacity:1,depthTest:true,depthWrite:true,polygonOffset:true,polygonOffsetFactor:-1,polygonOffsetUnits:-1,side:THREE.DoubleSide});
const selectionOutline=new THREE.Mesh(new THREE.BufferGeometry(),selectionMaterial);
selectionOutline.renderOrder=9999;selectionOutline.frustumCulled=false;faceOutline.add(selectionOutline)
const highlightMaterial=new THREE.MeshBasicMaterial({color:0x000000,transparent:true,opacity:settings.highlightOpacity,depthTest:true,depthWrite:false,side:THREE.FrontSide});
const highlightMesh=new THREE.Group();highlightMesh.renderOrder=998;highlightMesh.frustumCulled=false;
const highlightFaceGeometry=new THREE.PlaneGeometry(1,1);
const highlightFaceTransforms=[
 [0,0,.503,0,0,0],[0,0,-.503,0,Math.PI,0],
 [.503,0,0,0,Math.PI/2,0],[-.503,0,0,0,-Math.PI/2,0],
 [0,.503,0,-Math.PI/2,0,0],[0,-.503,0,Math.PI/2,0,0]
];
for(const [x,y,z,rx,ry,rz] of highlightFaceTransforms){
 const face=new THREE.Mesh(highlightFaceGeometry,highlightMaterial);
 face.position.set(x,y,z);face.rotation.set(rx,ry,rz);face.renderOrder=998;face.frustumCulled=false;
 highlightMesh.add(face);
}
selection.add(highlightMesh);
selection.renderOrder=998;selection.frustumCulled=false;selection.visible=false;worldRoot.add(selection);
function updateSelectionThickness(){
 const t=Math.max(.002,Math.min(.2,settings.selectionWidth)),outer=.5,inner=outer-t;
 const p=[[-outer,-outer,0],[outer,-outer,0],[outer,outer,0],[-outer,outer,0],[-inner,-inner,0],[inner,-inner,0],[inner,inner,0],[-inner,inner,0]];
 const indices=[];
 for(let i=0;i<4;i++){const n=(i+1)%4;indices.push(i,n,n+4,i,n+4,i+4)}
 const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(p.flat(),3));g.setIndex(indices);g.computeVertexNormals();g.computeBoundingSphere();
 const old=selectionOutline.geometry;selectionOutline.geometry=g;if(old)old.dispose();
}
function applySelectionStyle(){
 const outline=settings.selectionMode!=='highlight',highlight=settings.selectionMode!=='outline';
 faceOutline.visible=outline;highlightMesh.visible=highlight;
 selectionMaterial.color.set(settings.outlineColor||'#000000');
 const color=settings.highlightColor==='white'?0xffffff:0x000000;
 highlightMaterial.color.setHex(color);
 highlightMaterial.opacity=settings.highlightOpacity;
}
updateSelectionThickness();applySelectionStyle();
const selNormal=new THREE.Vector3(),selPoint=new THREE.Vector3(),selCenter=new THREE.Vector3(),selUpZ=new THREE.Vector3(0,0,1);
let selectionTick=0;
function updateSelection(now){
 if(now-selectionTick<50)return;selectionTick=now;
 refreshTarget();
 if(!selected){selection.visible=false;return}
 // Resolve the selected voxel centre and world-space face normal independently.
 selNormal.copy(selected.face.normal).transformDirection(selected.object.matrixWorld).normalize();
 selPoint.copy(selected.point).addScaledVector(selNormal,-.001);
 selCenter.set(Math.floor(selPoint.x)+.5,Math.floor(selPoint.y)+.5,Math.floor(selPoint.z)+.5);
 selection.position.copy(selCenter);
 // Keep the outline outside the highlight shell so transparent highlight pixels cannot tint its colour.
 faceOutline.position.copy(selNormal).multiplyScalar(.506);
 faceOutline.quaternion.setFromUnitVectors(selUpZ,selNormal);
 selection.visible=true;
}
const cameraTargetPosition=new THREE.Vector3(),cameraOrbitOffset=new THREE.Vector3();
let shadowColumnX=NaN,shadowColumnZ=NaN,shadowGroundY=0;
function updateCamera(){
 yaw=cameraTargetYaw;
 // At the exact top-down angle, world-up is parallel to the viewing direction.
 // Use the horizontal limiting up-vector so the camera remains stable at 90 degrees.
 const cp=Math.cos(cameraPitch),sp=Math.sin(cameraPitch);
 if(Math.abs(cp)<1e-7)camera.up.set(-Math.sin(cameraYaw),0,-Math.cos(cameraYaw));
 else camera.up.set(0,1,0);
 // Track actual surface (including mined tunnels and placed blocks) for the ground shadow.
 const columnX=Math.floor(player.x),columnZ=Math.floor(player.z);
 if(columnX!==shadowColumnX||columnZ!==shadowColumnZ||groundProbeDirty){
  shadowColumnX=columnX;shadowColumnZ=columnZ;shadowGroundY=cachedGroundTopAt(player.x,player.z,player.y-PLAYER_BOTTOM+.08);
 }
 // Keep camera zoom locked at 1x and attached to the player so player size stays constant at every altitude.
 const altAbove=Math.max(0,(player.y-PLAYER_BOTTOM)-shadowGroundY);
 if(isoCamera.zoom!==1){isoCamera.zoom=1;isoCamera.updateProjectionMatrix()}
 // Reuse camera vectors to avoid allocating new objects in the per-frame loop.
 cameraTargetPosition.set(player.x,player.y-.35,player.z);
 cameraOrbitOffset.set(Math.sin(cameraYaw)*cp,sp,Math.cos(cameraYaw)*cp).normalize().multiplyScalar(cameraDistance);
 camera.position.copy(cameraTargetPosition).add(cameraOrbitOffset);camera.lookAt(cameraTargetPosition);
 avatar.position.set(player.x,player.y-1.25,player.z);avatar.rotation.y=playerFacingYaw;avatar.visible=true;
 miningUniforms.uPlayerWorld.value.set(Math.floor(player.x)+.5,player.y-.45,Math.floor(player.z)+.5);
 miningUniforms.uPlayerCenter.value.set(player.x,player.y-.5,player.z);
 miningUniforms.uFeetY.value=player.y-PLAYER_BOTTOM;
 camHorizVec.set(-Math.sin(cameraYaw),-Math.cos(cameraYaw));
 miningUniforms.uCamHoriz.value.copy(camHorizVec);
 toCamVec.copy(cameraOrbitOffset).normalize();
 miningUniforms.uToCam.value.copy(toCamVec);
 miningUniforms.uCaveRadius.value=Math.max(3,Math.min(20,settings.miningRadius??8));
 miningUniforms.uCaveHeight.value=Math.max(0,Math.min(8,settings.miningHeight??4));
 miningUniforms.uMiningActive.value=miningMode?1:0;
 shadow.position.set(player.x,shadowGroundY+.035,player.z);shadow.visible=true;
 const sScale=Math.max(.35,1/(1+altAbove*.045));
 shadow.scale.set(sScale,sScale,1);
}
function smoothArrowCamera(dt){
 const blend=1-Math.exp(-14*Math.min(dt,.05));
 const yawDelta=Math.atan2(Math.sin(cameraTargetYaw-cameraYaw),Math.cos(cameraTargetYaw-cameraYaw));
 cameraYaw+=yawDelta*blend;
 cameraPitch+=(cameraTargetPitch-cameraPitch)*blend;
}
function getHitVoxel(hit){
 const pt=hit.point,n=hit.face?hit.face.normal:null;
 return [Math.floor(pt.x-(n?n.x*.05:0)),Math.floor(pt.y-(n?n.y*.05:.05)),Math.floor(pt.z-(n?n.z*.05:0))];
}
function isInsideCaveSlice(hit){
 if(!hit)return false;
 const [vx0,vy0,vz0]=getHitVoxel(hit);
 const cx=vx0+.5,cy=vy0+.5,cz=vz0+.5;
 const dx=Math.abs(cx-miningUniforms.uPlayerWorld.value.x);
 const dz=Math.abs(cz-miningUniforms.uPlayerWorld.value.z);
 const feetY=miningUniforms.uFeetY.value;
 const r=miningUniforms.uCaveRadius.value;
 const h=miningUniforms.uCaveHeight.value;
 const d=miningUniforms.uCaveDepth.value;
 if(dx>r+.502||dz>r+.502)return false;
 if(cy<feetY-d-.502||cy>feetY+h+.502)return false;
 if(vy0>=Math.floor(feetY+.05)){
  const front=(cx-miningUniforms.uPlayerWorld.value.x)*miningUniforms.uCamHoriz.value.x+(cz-miningUniforms.uPlayerWorld.value.z)*miningUniforms.uCamHoriz.value.y;
  if(front<.15)return false;
 }
 return true;
}
function isCameraSideHiddenJS(hit){
 if(miningMode||caveOccludeTarget<.5||!hit)return false;
 if(miningUniforms.uTransparencyOpacity.value<=.45)return false;
 const [vx0,vy0,vz0]=getHitVoxel(hit);
 if(vy0<Math.floor(miningUniforms.uFeetY.value+.05))return false;
 const pw=miningUniforms.uPlayerWorld.value,ch=miningUniforms.uCamHoriz.value;
 if((vx0+.5-pw.x)*ch.x+(vz0+.5-pw.z)*ch.y>.15)return false;
 const pc=miningUniforms.uPlayerCenter.value,tc=miningUniforms.uToCam.value;
 const vx=(vx0+.5)-pc.x,vy=(vy0+.5)-pc.y,vz=(vz0+.5)-pc.z;
 const t=vx*tc.x+vy*tc.y+vz*tc.z;
 if(t<=.05)return false;
 const px=vx-tc.x*t,py=vy-tc.y*t,pz=vz-tc.z*t;
 const tr=Math.max(1,miningUniforms.uTransparencyRadius.value);
 return px*px+py*py+pz*pz<tr*tr;
}
function isRayBlockedTowardCam(ox,oy,oz,tc){
 const maxS=Math.min(cameraDistance,220);
 for(let s=.2;s<=maxS;s+=.4){
  const by=Math.floor(oy+tc.y*s);
  if(by>MAX)break;
  if(by<=MIN_Y)continue;
  if(block(Math.floor(ox+tc.x*s),by,Math.floor(oz+tc.z*s))!==null)return true;
 }
 return false;
}
function checkCameraSideBlocked(){
 const tc=toCamVec;
 let rx=-tc.z,rz=tc.x;
 const rLen=Math.hypot(rx,rz);
 if(rLen>1e-4){rx/=rLen;rz/=rLen}else{rx=1;rz=0}
 // Only trigger transparency when the ENTIRE player (head, shoulders, chest, and legs) is blocked.
 // If the head or upper body is still visible above a 1-block cover, keep every block solid.
 const rays=[
  [player.x,player.y+.18,player.z],
  [player.x-rx*.18,player.y+.05,player.z-rz*.18],
  [player.x+rx*.18,player.y+.05,player.z+rz*.18],
  [player.x,player.y-.45,player.z],
  [player.x-rx*.2,player.y-.45,player.z-rz*.2],
  [player.x+rx*.2,player.y-.45,player.z+rz*.2],
  [player.x,player.y-.98,player.z]
 ];
 for(let i=0;i<rays.length;i++){
  if(!isRayBlockedTowardCam(rays[i][0],rays[i][1],rays[i][2],tc))return false;
 }
 return true;
}
const culledBlockVert=`
varying vec3 vColor;
varying vec3 vNormalDir;
varying vec3 vWorldPos;
varying float vSkyLight;
void main() {
 vColor = color;
 vSkyLight = aSkyLight;
 vNormalDir = normalize(mat3(modelMatrix) * normal);
 vec4 worldPosition = modelMatrix * vec4(position, 1.0);
 vWorldPos = worldPosition.xyz;
 gl_Position = projectionMatrix * viewMatrix * worldPosition;
}
`;
function makeCulledBlockMaterial(isTransparent){
 const m=new THREE.ShaderMaterial({
  vertexColors:true,
  transparent:isTransparent,
  depthTest:true,
  depthWrite:!isTransparent,
  side:THREE.FrontSide,
  polygonOffset:!isTransparent,
  polygonOffsetFactor:isTransparent?0:1,
  polygonOffsetUnits:isTransparent?0:1,
  vertexShader:'attribute float aSkyLight;\n'+culledBlockVert,
  fragmentShader:`
uniform vec3 uPlayerCenter;
${terrainLightingHelpers}
uniform float uTransparencyOpacity;
void main() {
 vec3 n = normalize(vNormalDir);
 if (!gl_FrontFacing) n = -n;
 float localAmt = computePlayerLightFactor(vWorldPos, n);
 if (vSkyLight + localAmt <= 0.008 && length(vWorldPos - uPlayerCenter) > 3.2) discard;
 vec3 lit = vSkyLight + localAmt <= 0.008 ? vec3(0.0) : computeVoxelLightWithLocal(vColor, vNormalDir, vSkyLight, localAmt);
 lit = applyWorldFog(lit, vWorldPos);
 float alpha = ${isTransparent?'clamp(1.0 - uTransparencyOpacity, 0.0, 1.0)':'1.0'};
 gl_FragColor = vec4(lit, alpha);
 #include <colorspace_fragment>
}
`
 });
 m.uniforms=miningUniforms;
 return m;
}
const transGeom=new THREE.BufferGeometry();
const transMesh=new THREE.Mesh(transGeom,makeCulledBlockMaterial(true));
transMesh.visible=false;transMesh.frustumCulled=false;transMesh.renderOrder=2;
worldRoot.add(transMesh);
let cachedTransMeshKey='',cachedSkyMapEditVer=-1;
const transSkyCache=new Map();
function getTransSkyLight(x,y,z){
 if(cachedSkyMapEditVer!==worldEditVersion){transSkyCache.clear();cachedSkyMapEditVer=worldEditVersion}
 const k=key(x,y,z);
 let v=transSkyCache.get(k);
 if(v===undefined){v=worldSkyLightAt(x,y,z);transSkyCache.set(k,v)}
 return v;
}
function pushCulledBlockFace(buf,bx,by,bz,fi,type,skyLight){
 const f=faces[fi],n=f.d,fv=f.v;
 const shade=n[1]===1?1.13:n[1]===-1?.65:n[0]!==0?.83:.92;
 const col=colors[type]||colors.stone;
 const addQ=(pts,c)=>{
  const base=buf.vCount;
  for(let i=0;i<4;i++){
   buf.pos.push(bx+pts[i][0],by+pts[i][1],bz+pts[i][2]);
   buf.norm.push(n[0],n[1],n[2]);
   buf.col.push(c.r*shade,c.g*shade,c.b*shade);
   buf.sky.push(skyLight);
  }
  buf.idx.push(base,base+1,base+2,base,base+2,base+3);
  buf.vCount+=4;
 };
 if(type==='grass'&&n[1]===0){
  const lowerPts=fv.map(p=>[p[0],Math.min(p[1],.75),p[2]]);
  const upperPts=fv.map(p=>[p[0],Math.max(p[1],.75),p[2]]);
  addQ(lowerPts,colors.dirt);
  addQ(upperPts,colors.grass);
 }else{
  addQ(fv,col);
 }
}
function uploadCulledGeom(geom,buf){
 if(!buf.vCount){return false}
 geom.setAttribute('position',new THREE.Float32BufferAttribute(buf.pos,3));
 geom.setAttribute('normal',new THREE.Float32BufferAttribute(buf.norm,3));
 geom.setAttribute('color',new THREE.Float32BufferAttribute(buf.col,3));
 geom.setAttribute('aSkyLight',new THREE.Float32BufferAttribute(buf.sky,1));
 geom.setIndex(buf.idx);
 geom.computeBoundingSphere();
 return true;
}
function rebuildAutoTransparencyMeshes(){
 const amount=miningUniforms.uTransparencyOpacity.value;
 if(miningMode||!settings.autoBlockTransparency||caveOccludeTarget<.5||amount<=.001||amount>=.999){
  transMesh.visible=false;
  return;
 }
 const r=Math.max(1,Math.min(12,Number(settings.transparencyRadius)||3));
 // Render smooth transparent faces for nearby blocks while the shader cuts the entire sightline even in deep caves.
 const maxT=24;
 const pc=miningUniforms.uPlayerCenter.value,tc=miningUniforms.uToCam.value;
 const minVoxelY=Math.floor(miningUniforms.uFeetY.value+.05);
 const rSq=r*r;
 const transList=[],removedSet=new Set();
 const ax=Math.abs(tc.x),ay=Math.abs(tc.y),az=Math.abs(tc.z);
 const pw=miningUniforms.uPlayerWorld.value,ch=miningUniforms.uCamHoriz.value;
 const checkVoxel=(bx,by,bz)=>{
  if(by<minVoxelY||by<MIN_Y||by>MAX)return;
  if((bx+.5-pw.x)*ch.x+(bz+.5-pw.z)*ch.y>.15)return;
  const vx=(bx+.5)-pc.x,vy=(by+.5)-pc.y,vz=(bz+.5)-pc.z;
  const t=vx*tc.x+vy*tc.y+vz*tc.z;
  if(t<=.05||t>maxT)return;
  const px=vx-tc.x*t,py=vy-tc.y*t,pz=vz-tc.z*t;
  if(px*px+py*py+pz*pz>=rSq)return;
  const type=block(bx,by,bz);
  if(!type)return;
  removedSet.add(key(bx,by,bz));
  transList.push({x:bx,y:by,z:bz,t,type});
 };
 const tMin=.05,tMax=maxT;
 if(ax>=ay&&ax>=az){
  const p0=pc.x+tc.x*tMin,p1=pc.x+tc.x*tMax;
  const xStart=Math.floor(Math.min(p0,p1)-r-.6),xEnd=Math.floor(Math.max(p0,p1)+r+.6);
  const padY=Math.ceil(r*Math.sqrt(1+ay*ay/(ax*ax))+.6);
  const padZ=Math.ceil(r*Math.sqrt(1+az*az/(ax*ax))+.6);
  for(let bx=xStart;bx<=xEnd;bx++){
   const tEst=((bx+.5)-pc.x)/tc.x;
   if(tEst<-r-1||tEst>maxT+r+1)continue;
   const tClamped=Math.max(tMin,Math.min(tMax,tEst));
   const cy=pc.y+tc.y*tClamped,cz=pc.z+tc.z*tClamped;
   const y0=Math.max(minVoxelY,MIN_Y,Math.floor(cy-padY)),y1=Math.min(MAX,Math.ceil(cy+padY));
   const z0=Math.floor(cz-padZ),z1=Math.ceil(cz+padZ);
   for(let by=y0;by<=y1;by++)for(let bz=z0;bz<=z1;bz++)checkVoxel(bx,by,bz);
  }
 }else if(ay>=az){
  const p0=pc.y+tc.y*tMin,p1=pc.y+tc.y*tMax;
  const yStart=Math.max(minVoxelY,MIN_Y,Math.floor(Math.min(p0,p1)-r-.6)),yEnd=Math.min(MAX,Math.floor(Math.max(p0,p1)+r+.6));
  const padX=Math.ceil(r*Math.sqrt(1+ax*ax/(ay*ay))+.6);
  const padZ=Math.ceil(r*Math.sqrt(1+az*az/(ay*ay))+.6);
  for(let by=yStart;by<=yEnd;by++){
   const tEst=((by+.5)-pc.y)/tc.y;
   if(tEst<-r-1||tEst>maxT+r+1)continue;
   const tClamped=Math.max(tMin,Math.min(tMax,tEst));
   const cx=pc.x+tc.x*tClamped,cz=pc.z+tc.z*tClamped;
   const x0=Math.floor(cx-padX),x1=Math.ceil(cx+padX);
   const z0=Math.floor(cz-padZ),z1=Math.ceil(cz+padZ);
   for(let bx=x0;bx<=x1;bx++)for(let bz=z0;bz<=z1;bz++)checkVoxel(bx,by,bz);
  }
 }else{
  const p0=pc.z+tc.z*tMin,p1=pc.z+tc.z*tMax;
  const zStart=Math.floor(Math.min(p0,p1)-r-.6),zEnd=Math.floor(Math.max(p0,p1)+r+.6);
  const padX=Math.ceil(r*Math.sqrt(1+ax*ax/(az*az))+.6);
  const padY=Math.ceil(r*Math.sqrt(1+ay*ay/(az*az))+.6);
  for(let bz=zStart;bz<=zEnd;bz++){
   const tEst=((bz+.5)-pc.z)/tc.z;
   if(tEst<-r-1||tEst>maxT+r+1)continue;
   const tClamped=Math.max(tMin,Math.min(tMax,tEst));
   const cx=pc.x+tc.x*tClamped,cy=pc.y+tc.y*tClamped;
   const x0=Math.floor(cx-padX),x1=Math.ceil(cx+padX);
   const y0=Math.max(minVoxelY,MIN_Y,Math.floor(cy-padY)),y1=Math.min(MAX,Math.ceil(cy+padY));
   for(let bx=x0;bx<=x1;bx++)for(let by=y0;by<=y1;by++)checkVoxel(bx,by,bz);
  }
 }
 // Sort back-to-front so transparent outer faces blend cleanly over the player.
 transList.sort((a,b)=>b.t-a.t);
 const transBuf={pos:[],norm:[],col:[],sky:[],idx:[],vCount:0};
 const baseSky=Math.max(0,Math.min(1,cachedSkyTarget));
 for(let i=0;i<transList.length;i++){
  const item=transList[i];
  for(let fi=0;fi<6;fi++){
   const d=faces[fi].d;
   const nx=item.x+d[0],ny=item.y+d[1],nz=item.z+d[2];
   if(ny<MIN_Y||ny>MAX){
    pushCulledBlockFace(transBuf,item.x,item.y,item.z,fi,item.type,baseSky);
    continue;
   }
   const nk=key(nx,ny,nz);
   // Skip internal shared faces between adjacent transparent blocks so there is zero X-ray clutter.
   if(removedSet.has(nk))continue;
   if(block(nx,ny,nz)===null){
    const fSky=Math.max(baseSky,getTransSkyLight(nx,ny,nz));
    pushCulledBlockFace(transBuf,item.x,item.y,item.z,fi,item.type,fSky);
   }
  }
 }
 transMesh.visible=uploadCulledGeom(transGeom,transBuf);
}
function updateCameraOcclusion(){
 if(miningMode||!settings.autoBlockTransparency){
  caveOccludeTarget=0;
  smoothCaveOcclude=0;
  cachedOccludeKey='';
  cachedTransMeshKey='';
  miningUniforms.uCaveOccludeActive.value=0;
  transMesh.visible=false;
  return;
 }
 const oKey=Math.floor(player.x*2)+','+Math.floor(player.y*2)+','+Math.floor(player.z*2)+','+Math.round(cameraYaw*24)+','+Math.round(cameraPitch*24)+':'+worldEditVersion;
 if(oKey!==cachedOccludeKey){
  cachedOccludeKey=oKey;
  caveOccludeTarget=checkCameraSideBlocked()?1:0;
 }
 smoothCaveOcclude=caveOccludeTarget;
 miningUniforms.uCaveOccludeActive.value=smoothCaveOcclude;
 const mKey=oKey+'|'+smoothCaveOcclude+'|'+(settings.transparencyRadius??3)+'|'+(settings.transparencyOpacity??70)+'|'+Math.round(cachedSkyTarget*10);
 if(mKey!==cachedTransMeshKey){
  cachedTransMeshKey=mKey;
  rebuildAutoTransparencyMeshes();
 }
}
function sampleLightAtlasHitJS(wx,wy,wz){
 if(!playerLightOn||miningUniforms.uLightReady.value<.5||!lightTex.image||!lightTex.image.data)return false;
 const org=miningUniforms.uLightOrigin.value;
 const lx=Math.floor(wx-org.x+LIGHT_R),ly=Math.floor(wy-org.y+LIGHT_R),lz=Math.floor(wz-org.z+LIGHT_R);
 if(lx<0||lx>=LIGHT_DIM||ly<0||ly>=LIGHT_DIM||lz<0||lz>=LIGHT_DIM)return false;
 const sx=ly%5,sy=Math.floor(ly/5);
 const idx=((sy*LIGHT_DIM+lz)*LIGHT_ATLAS_SIZE+sx*LIGHT_DIM+lx)*4;
 const data=lightTex.image.data;
 return data[idx+3]>128&&(data[idx]>2||data[idx+1]>2);
}
function isHitVisibleInWorld(hit){
 if(!hit||!hit.face)return false;
 const pc=miningUniforms.uPlayerCenter.value;
 const p=hit.point,n=hit.face.normal;
 const dist=Math.hypot(p.x-pc.x,p.y-pc.y,p.z-pc.z);
 // In mining mode or underground, never allow mining distant surface blocks through the void.
 if((miningMode||cachedSkyTarget<.25)&&dist>14)return false;
 // Unlit blocks beyond the player's immediate dark radius are invisible and unmineable.
 const nx=Math.floor(p.x+n.x*.05),ny=Math.floor(p.y+n.y*.05),nz=Math.floor(p.z+n.z*.05);
 const sky=getTransSkyLight(nx,ny,nz);
 if(sky>.008)return true;
 if(dist<=3.2)return true;
 if(playerLightOn&&dist<=12&&sampleLightAtlasHitJS(nx,ny,nz))return true;
 return false;
}
function refreshTarget(){
 ray.far=cameraDistance+CH*2;
 camera.updateMatrixWorld(true);
 ray.setFromCamera(mouseNDC,camera);
 rayCandidates.length=0;
 for(const m of loaded.values())if(!m.geometry.boundingBox||ray.ray.intersectsBox(m.geometry.boundingBox))rayCandidates.push(m);
 const hits=ray.intersectObjects(rayCandidates,false);
 if(miningMode&&hits.length){
  // Only target visible, lit, in-slice blocks—never hidden blocks or the surface grass from underground.
  selected=hits.find(h=>isInsideCaveSlice(h)&&!isCameraSideHiddenJS(h)&&isHitVisibleInWorld(h))||null;
 }else if(smoothCaveOcclude>.5&&hits.length){
  selected=hits.find(h=>!isCameraSideHiddenJS(h)&&isHitVisibleInWorld(h))||null;
 }else{
  selected=hits.find(h=>isHitVisibleInWorld(h))||null;
 }
}
const breakParticles=[];
const particleGeometry=new THREE.BoxGeometry(.14,.14,.14);
const particleMaterials={
 grass:new THREE.MeshBasicMaterial({color:0x69c94b}),
 dirt:new THREE.MeshBasicMaterial({color:0x8b4b32}),
 stone:new THREE.MeshBasicMaterial({color:0x858b8d}),
 sand:new THREE.MeshBasicMaterial({color:0xd8c080})
};
const particleGroup=new THREE.Group();
worldRoot.add(particleGroup);
const particlePool=[];
function spawnBreakParticles(bx,by,bz,type){
 const pMat=particleMaterials[type]||particleMaterials.stone;
 for(let i=0;i<10;i++){
  const mesh=particlePool.pop()||new THREE.Mesh(particleGeometry,pMat);
  mesh.material=pMat;
  mesh.scale.setScalar(1);
  mesh.position.set(bx+.2+Math.random()*.6,by+.2+Math.random()*.6,bz+.2+Math.random()*.6);
  mesh.renderOrder=4;
  particleGroup.add(mesh);
  breakParticles.push({
   mesh,
   vx:(Math.random()-.5)*4.2,
   vy:1.8+Math.random()*2.8,
   vz:(Math.random()-.5)*4.2,
   rx:(Math.random()-.5)*8,
   ry:(Math.random()-.5)*8,
   life:.42+Math.random()*.22,
   maxLife:.64
  });
 }
}
function updateBreakParticles(dt){
 for(let i=breakParticles.length-1;i>=0;i--){
  const p=breakParticles[i];
  p.life-=dt;
  if(p.life<=0){
   particleGroup.remove(p.mesh);
   if(particlePool.length<120)particlePool.push(p.mesh);
   breakParticles.splice(i,1);
   continue;
  }
  p.vy-=13*dt;
  p.mesh.position.x+=p.vx*dt;
  p.mesh.position.y+=p.vy*dt;
  p.mesh.position.z+=p.vz*dt;
  p.mesh.rotation.x+=p.rx*dt;
  p.mesh.rotation.y+=p.ry*dt;
  const s=Math.max(.01,p.life/p.maxLife);
  p.mesh.scale.setScalar(s);
 }
}
function setMiningMode(enabled){
 miningMode=Boolean(enabled);
 miningUniforms.uMiningActive.value=miningMode?1:0;
 selected=null;selection.visible=false;
}
function toggleMiningMode(){setMiningMode(!miningMode)}
function worldSkyLightAt(x,y,z){
 const top=Math.max(height(x,z),columnEditTops.get(x+','+z)??(MIN_Y-1));
 if(y>top)return 1;
 const checkOpen=(cx,cy,cz)=>{
  const cTop=Math.max(height(cx,cz),columnEditTops.get(cx+','+cz)??(MIN_Y-1));
  if(cy>cTop)return true;
  if(!editsByColumn.has(cx+','+cz))return false;
  for(let yy=cy;yy<=cTop;yy++){if(block(cx,yy,cz)!==null)return false}
  return true;
 };
 if(checkOpen(x,y,z))return 1;
 const falloff=[1,.72,.48,.28,.14,.06,.02,0];
 const visited=new Set([key(x,y,z)]),queue=[[x,y,z,0]];
 let qi=0;
 while(qi<queue.length&&qi<140){
  const [qx,qy,qz,d]=queue[qi++];
  if(d>=6)continue;
  const nd=d+1;
  for(const [ox,oy,oz] of [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]]){
   const nx=qx+ox,ny=qy+oy,nz=qz+oz;
   if(ny<MIN_Y||ny>MAX+1)continue;
   const nk=key(nx,ny,nz);
   if(visited.has(nk)||block(nx,ny,nz)!==null)continue;
   visited.add(nk);
   if(checkOpen(nx,ny,nz))return falloff[nd]??0;
   queue.push([nx,ny,nz,nd]);
  }
 }
 return 0;
}
let smoothPlayerSky=1,cachedSkyKey='',cachedSkyTarget=1,lastShadowOpacity=-1;
let lightingWorker=null,lightJobSeq=0,lightLastKey='',lightLastOriginX=0,lightLastOriginY=0,lightLastOriginZ=0;
function applyLightAtlasResult(ox,oy,oz,atlas){
 lightTex.image.data=atlas;
 lightTex.needsUpdate=true;
 miningUniforms.uLightOrigin.value.set(ox,oy,oz);
 miningUniforms.uLightReady.value=1;
}
function computeLightAtlasSync(ox,oy,oz){
 const cellCount=LIGHT_DIM*LIGHT_DIM*LIGHT_DIM;
 const solid=new Uint8Array(cellCount);
 const distMap=new Int8Array(cellCount);distMap.fill(-1);
 for(let lx=0;lx<LIGHT_DIM;lx++){
  const wx=ox+lx-LIGHT_R;
  for(let ly=0;ly<LIGHT_DIM;ly++){
   const wy=oy+ly-LIGHT_R,base=(lx*LIGHT_DIM+ly)*LIGHT_DIM;
   for(let lz=0;lz<LIGHT_DIM;lz++){if(block(wx,wy,oz+lz-LIGHT_R)!==null)solid[base+lz]=1}
  }
 }
 const strideX=LIGHT_DIM*LIGHT_DIM,strideY=LIGHT_DIM,maxAirSteps=LIGHT_R+2;
 const queue=new Int32Array(cellCount);let qHead=0,qTail=0;
 const startIdx=(LIGHT_R*LIGHT_DIM+LIGHT_R)*LIGHT_DIM+LIGHT_R;
 if(!solid[startIdx]){distMap[startIdx]=0;queue[qTail++]=startIdx}
 while(qHead<qTail){
  const idx=queue[qHead++],d=distMap[idx];if(d>=maxAirSteps)continue;
  const nd=d+1,lx=Math.floor(idx/strideX),rem=idx-lx*strideX,ly=Math.floor(rem/strideY),lz=rem-ly*strideY;
  if(lx+1<LIGHT_DIM){const ni=idx+strideX;if(!solid[ni]&&distMap[ni]===-1){distMap[ni]=nd;queue[qTail++]=ni}}
  if(lx-1>=0){const ni=idx-strideX;if(!solid[ni]&&distMap[ni]===-1){distMap[ni]=nd;queue[qTail++]=ni}}
  if(ly+1<LIGHT_DIM){const ni=idx+strideY;if(!solid[ni]&&distMap[ni]===-1){distMap[ni]=nd;queue[qTail++]=ni}}
  if(ly-1>=0){const ni=idx-strideY;if(!solid[ni]&&distMap[ni]===-1){distMap[ni]=nd;queue[qTail++]=ni}}
  if(lz+1<LIGHT_DIM){const ni=idx+1;if(!solid[ni]&&distMap[ni]===-1){distMap[ni]=nd;queue[qTail++]=ni}}
  if(lz-1>=0){const ni=idx-1;if(!solid[ni]&&distMap[ni]===-1){distMap[ni]=nd;queue[qTail++]=ni}}
 }
 const hasLOS=(tx,ty,tz)=>{
  const dx=tx-LIGHT_R,dy=ty-LIGHT_R,dz=tz-LIGHT_R;
  let ix=LIGHT_R,iy=LIGHT_R,iz=LIGHT_R;
  const sx=dx>0?1:dx<0?-1:0,sy=dy>0?1:dy<0?-1:0,sz=dz>0?1:dz<0?-1:0;
  const ddx=sx?Math.abs(1/dx):1e9,ddy=sy?Math.abs(1/dy):1e9,ddz=sz?Math.abs(1/dz):1e9;
  let mx=sx?.5*ddx:1e9,my=sy?.5*ddy:1e9,mz=sz?.5*ddz:1e9;
  for(let s=0;s<48;s++){
   if(ix===tx&&iy===ty&&iz===tz)return true;
   if(mx<my){if(mx<mz){ix+=sx;mx+=ddx}else{iz+=sz;mz+=ddz}}
   else if(my<mz){iy+=sy;my+=ddy}else{iz+=sz;mz+=ddz}
   if(ix===tx&&iy===ty&&iz===tz)return true;
   if(ix<0||ix>=LIGHT_DIM||iy<0||iy>=LIGHT_DIM||iz<0||iz>=LIGHT_DIM)return false;
   if(solid[(ix*LIGHT_DIM+iy)*LIGHT_DIM+iz])return false;
  }
  return true;
 };
 const atlas=new Uint8Array(LIGHT_ATLAS_SIZE*LIGHT_ATLAS_SIZE*4);
 for(let i=0;i<qTail;i++){
  const idx=queue[i],airDist=distMap[idx];
  const lx=Math.floor(idx/strideX),rem=idx-lx*strideX,ly=Math.floor(rem/strideY),lz=rem-ly*strideY;
  if((lx-LIGHT_R)**2+(ly-LIGHT_R)**2+(lz-LIGHT_R)**2>LIGHT_R*LIGHT_R)continue;
  const bounce=Math.max(0,1-airDist/(maxAirSteps+.5));
  const sx=ly%5,sy=Math.floor(ly/5),outIdx=((sy*LIGHT_DIM+lz)*LIGHT_ATLAS_SIZE+sx*LIGHT_DIM+lx)*4;
  atlas[outIdx]=hasLOS(lx,ly,lz)?255:0;
  atlas[outIdx+1]=Math.round(bounce*bounce*255);
  atlas[outIdx+3]=255;
 }
 applyLightAtlasResult(ox,oy,oz,atlas);
}
try{
 lightingWorker=new Worker(new URL('./js/lighting-worker.js',import.meta.url),{type:'module'});
 lightingWorker.onmessage=({data})=>{
  if(!data||data.jobId<lightJobSeq-1)return;
  if(data.error){computeLightAtlasSync(lightLastOriginX,lightLastOriginY,lightLastOriginZ);return}
  applyLightAtlasResult(data.ox,data.oy,data.oz,data.atlas);
 };
 lightingWorker.onerror=()=>{
  if(lightingWorker){lightingWorker.terminate();lightingWorker=null}
  if(playerLightOn)computeLightAtlasSync(lightLastOriginX,lightLastOriginY,lightLastOriginZ);
 };
}catch{lightingWorker=null}
function gatherLocalEdits(ox,oy,oz){
 const minX=ox-LIGHT_R,maxX=ox+LIGHT_R,minY=oy-LIGHT_R,maxY=oy+LIGHT_R,minZ=oz-LIGHT_R,maxZ=oz+LIGHT_R;
 const minCX=Math.floor(minX/CH),maxCX=Math.floor(maxX/CH),minCZ=Math.floor(minZ/CH),maxCZ=Math.floor(maxZ/CH);
 const buf=[];
 for(let cx=minCX;cx<=maxCX;cx++)for(let cz=minCZ;cz<=maxCZ;cz++){
  const set=editsByChunk.get(cx+','+cz);if(!set)continue;
  for(const k of set){
   const parts=k.split(',');
   const x=Number(parts[0]),y=Number(parts[1]),z=Number(parts[2]);
   if(x>=minX&&x<=maxX&&y>=minY&&y<=maxY&&z>=minZ&&z<=maxZ){
    buf.push(x,y,z,edits.get(k)!==null?1:0);
   }
  }
 }
 return buf.length?new Int32Array(buf):null;
}
function requestPlayerLightVolume(ox,oy,oz){
 lightLastOriginX=ox;lightLastOriginY=oy;lightLastOriginZ=oz;
 if(lightingWorker){
  const localEdits=gatherLocalEdits(ox,oy,oz);
  const transfer=localEdits?[localEdits.buffer]:[];
  lightingWorker.postMessage({jobId:++lightJobSeq,ox,oy,oz,localEdits},transfer);
 }else{
  computeLightAtlasSync(ox,oy,oz);
 }
}
let smoothPlayerLightAmt=0,smoothLightPosInit=false,smoothSkyBlend=1,lastBgBlend=-1;
const smoothLightPos=new THREE.Vector3();
function updateLightingSystem(dt,nowSec){
 const safeDt=Math.min(dt,.05);
 const pbx=Math.floor(player.x),pby=Math.floor(player.y),pbz=Math.floor(player.z);
 const skyKey=pbx+','+pby+','+pbz+':'+worldEditVersion;
 if(skyKey!==cachedSkyKey){
  cachedSkyKey=skyKey;
  cachedSkyTarget=worldSkyLightAt(pbx,pby,pbz);
 }
 smoothPlayerSky+=(cachedSkyTarget-smoothPlayerSky)*(1-Math.exp(-5.5*safeDt));
 // Sky blue outdoors & above ground; dark grey (#1e1e1e) void in mining mode or deep unlit caves.
 const targetSkyBlend=(!miningMode&&cachedSkyTarget>=.15)?1:0;
 smoothSkyBlend+=(targetSkyBlend-smoothSkyBlend)*(1-Math.exp(-5.0*safeDt));
 if(Math.abs(smoothSkyBlend-lastBgBlend)>.002){
  lastBgBlend=smoothSkyBlend;
  scene.background.lerpColors(VOID_BG_COLOR,SKY_BG_COLOR,smoothSkyBlend);
  renderer.setClearColor(scene.background,1);
  miningUniforms.uFogColor.value.copy(scene.background);
  miningUniforms.uFogHorizonColor.value.lerpColors(VOID_BG_COLOR,SKY_HORIZON_COLOR,smoothSkyBlend);
 }
 hemiLight.intensity=1.8*smoothPlayerSky;
 sun.intensity=1.65*smoothPlayerSky;
 let nextShadowOpacity=.34*smoothPlayerSky;
 const lightBlend=1-Math.exp(-6.5*safeDt);
 smoothPlayerLightAmt+=((playerLightOn?1:0)-smoothPlayerLightAmt)*lightBlend;
 if(playerLightOn||smoothPlayerLightAmt>.004){
  if(playerLightOn){
   let ox=pbx,oy=Math.floor(player.y+.1),oz=pbz;
   if(block(ox,oy,oz)!==null)oy=Math.floor(player.y-.5);
   const lKey=ox+','+oy+','+oz+':'+worldEditVersion;
   if(lKey!==lightLastKey){
    lightLastKey=lKey;
    requestPlayerLightVolume(ox,oy,oz);
   }
  }
  const flicker=.975+.025*Math.sin(nowSec*5.2);
  const tx=player.x,ty=player.y+.22,tz=player.z;
  if(!smoothLightPosInit){smoothLightPos.set(tx,ty,tz);smoothLightPosInit=true}
  else{
   const pBlend=1-Math.exp(-10*safeDt);
   smoothLightPos.x+=(tx-smoothLightPos.x)*pBlend;
   smoothLightPos.y+=(ty-smoothLightPos.y)*pBlend;
   smoothLightPos.z+=(tz-smoothLightPos.z)*pBlend;
  }
  miningUniforms.uPlayerLightPos.value.copy(smoothLightPos);
  miningUniforms.uPlayerLightIntensity.value=1.08*flicker*smoothPlayerLightAmt;
  playerLight.position.set(smoothLightPos.x,smoothLightPos.y+.2,smoothLightPos.z);
  playerLight.intensity=2.4*flicker*smoothPlayerLightAmt;
  if(playerModel&&playerModel.setLight){
   playerModel.setLight(.88*flicker*smoothPlayerLightAmt*(1-smoothPlayerSky*.6));
  }
  nextShadowOpacity=Math.max(nextShadowOpacity,.34*smoothPlayerLightAmt);
 }else{
  smoothPlayerLightAmt=0;
  miningUniforms.uPlayerLightIntensity.value=0;
  playerLight.intensity=0;
  if(playerModel&&playerModel.setLight)playerModel.setLight(0);
 }
 if(Math.abs(nextShadowOpacity-lastShadowOpacity)>.003){
  lastShadowOpacity=nextShadowOpacity;
  shadow.material.opacity=nextShadowOpacity;
 }
}
function togglePlayerLight(){
 playerLightOn=!playerLightOn;
 if(playerLightOn)lightLastKey='';
}
function blockOverlapsPlayer(x,y,z){
 const r=.16,bodyBottom=player.y-1.25,bodyTop=player.y+.25;
 return x<player.x+r&&x+1>player.x-r&&z<player.z+r&&z+1>player.z-r&&y<bodyTop&&y+1>bodyBottom;
}
function edit(place){
 refreshTarget();if(!selected||!isHitVisibleInWorld(selected))return;
 const p=selected.point,n=selected.face.normal;
 // Pick the voxel immediately outside the hit face for placement, and inside it for mining.
 const step=place?.501:-.001;
 const x=Math.floor(p.x+n.x*step),y=Math.floor(p.y+n.y*step),z=Math.floor(p.z+n.z*step);
 if(y<MIN_Y||y>MAX)return;
 if(place){
  if(block(x,y,z)!==null||blockOverlapsPlayer(x,y,z))return;
  setBlockEdit(x,y,z,'stone');
 }else{
  const prevType=block(x,y,z);
  if(prevType===null)return;
  if(y<=MIN_Y)return;
  setBlockEdit(x,y,z,null);
  spawnBreakParticles(x,y,z,prevType);
 }
 refreshEditedColumnTop(x,z);
 shadowColumnX=NaN;
 if(playerLightOn)lightLastKey='';
 rebuildAt(x,z);
 refreshTarget();
 if(playerModel)playerModel.triggerSwing();
}
let gameStarted=false,gameReady=false,isMiningHeld=false,nextHoldMineAt=0;
const playButton=document.querySelector('#play'),loadStatus=document.querySelector('#loadStatus');
playButton.onclick=()=>{if(!gameReady)return;gameStarted=true;document.querySelector('#start').style.display='none';document.body.classList.add('game-active');document.querySelector('#cross').style.left=(innerWidth/2)+'px';document.querySelector('#cross').style.top=(innerHeight/2)+'px';document.querySelector('#cross').style.display='block'};
const panel=document.querySelector('#settings');
let lastJumpTapAt=0;
function toggleSettings(){settingsOpen=!settingsOpen;isMiningHeld=false;lastJumpTapAt=0;panel.classList.toggle('open',settingsOpen);document.querySelector('#cross').style.display=gameStarted&&!settingsOpen?'block':'none';if(!settingsOpen)hideGpCursor();else if(gpCursorConnected)showGpCursorAtPanelCenter()}
function enableFly(){fly=true;vy=0;grounded=false}
function disableFly(){fly=false;vy=0}
function toggleFly(){if(fly)disableFly();else enableFly()}
function handleJumpTap(now){
 if(lastJumpTapAt&&now-lastJumpTapAt<=320){
  lastJumpTapAt=0;
  toggleFly();
  return;
 }
 lastJumpTapAt=now;
}
document.addEventListener('keydown',e=>{
 if(!gameStarted&&!settingsOpen&&e.code==='KeyA'&&!e.repeat){
  const tag=e.target&&e.target.tagName;
  if(tag==='INPUT'||tag==='TEXTAREA')return;
  if(gameReady){e.preventDefault();playButton.onclick()}
  return;
 }
 if(e.code==='KeyP'&&!e.repeat){e.preventDefault();toggleSettings();return}
 if(e.code==='KeyM'&&!e.repeat){e.preventDefault();toggleMiningMode();return}
 if(e.code==='KeyL'&&!e.repeat){e.preventDefault();togglePlayerLight();return}
 if(e.code==='KeyG'&&!e.repeat){e.preventDefault();toggleFly()}
 if(e.code.startsWith("Arrow")||e.code==="Numpad8"||e.code==="Numpad5"||e.code==="Numpad4"||e.code==="Numpad6"){
  const tag=e.target&&e.target.tagName;
  if(tag==='INPUT'||tag==='TEXTAREA')return;
  e.preventDefault();
  if(e.code==="ArrowLeft"||e.code==="Numpad4")cameraTargetYaw-=.075*settings.arrowTurn;
  if(e.code==="ArrowRight"||e.code==="Numpad6")cameraTargetYaw+=.075*settings.arrowTurn;
  // Up / Numpad 8 raises the camera; Down / Numpad 5 lowers it.
  if(e.code==="ArrowUp"||e.code==="Numpad8")cameraTargetPitch=Math.min(Math.PI/2,cameraTargetPitch+.045*settings.arrowTurn);
  if(e.code==="ArrowDown"||e.code==="Numpad5")cameraTargetPitch=Math.max(.45,cameraTargetPitch-.06*settings.arrowTurn);
  return;
 }
 if(e.code==='Space'){
  e.preventDefault();
  if(!e.repeat&&gameStarted&&!settingsOpen)handleJumpTap(performance.now());
 }
 keys[e.code]=true;
});
document.querySelector('#closeSettings').onclick=toggleSettings;
const maxFpsOptions=[...document.querySelectorAll('[data-max-fps]')];
function applyMaxFps(value){
 const requested=Number(value);
 const next=[0,30,60].includes(requested)?requested:0;
 settings.maxFps=next;
 maxFpsOptions.forEach(option=>{const active=Number(option.dataset.maxFps)===next;option.classList.toggle('active',active);option.setAttribute('aria-pressed',String(active))});
}
maxFpsOptions.forEach(option=>option.addEventListener('click',()=>applyMaxFps(option.dataset.maxFps)));
applyMaxFps(settings.maxFps);
function formatSettingValue(key,val,suffix=''){
 if(key==='cameraFov')return Math.round(val)+suffix;
 if(key==='arrowTurn'||key==='cursorSensitivity')return val.toFixed(2)+suffix;
 if(key==='speed')return (val%1?val.toFixed(1):val.toFixed(0))+suffix;
 return Math.round(val)+suffix;
}
function bindRange(id,key,out,suffix=''){
 const el=document.getElementById(id),o=document.getElementById(out);
 if(!el)return;
 const apply=()=>{
  const raw=Number(el.value);
  settings[key]=raw;
  if(key==='cameraFov'){settings.cameraFov=Math.max(5,Math.min(115,raw));applyFov();updateChunks(performance.now(),true)}
  if(key==='resolution'){applyResolution();if(o)o.value=resolutionPercent+'%';return}
  if(key==='renderDistance'){settings.renderDistance=Math.max(4,Math.min(26,Math.round(raw)));updateFogRange();updateChunks(performance.now(),true)}
  if(o)o.value=formatSettingValue(key,settings[key],suffix);
  if(key==='render')updateChunks();
 };
 el.value=String(settings[key]);
 if(o)o.value=key==='resolution'?resolutionPercent+'%':formatSettingValue(key,settings[key],suffix);
 el.addEventListener('input',apply);
}
function bindCheck(id,key){const el=document.getElementById(id);if(!el)return;el.checked=Boolean(settings[key]);el.addEventListener('change',e=>settings[key]=e.target.checked)}
function applyStartupCameraSettings(){
 settings.cameraFov=55;applyFov();
 // View zoom is permanently locked at 1x; only the FOV control changes the view.
 isoCamera.zoom=1;isoCamera.updateProjectionMatrix();
 cameraDistance=24*CAMERA_DISTANCE_SCALE;
 updateCamera();
}
applyStartupCameraSettings();
let outlineRebuildQueue=[],outlineRebuildPending=false;function rebuildLoadedChunks(){for(const m of reusableChunkMeshes.values())disposeChunkMesh(m);reusableChunkMeshes.clear();outlineRebuildQueue=[...loaded.keys()];outlineRebuildPending=true}function processOutlineRebuildQueue(){if(!outlineRebuildPending)return;const id=outlineRebuildQueue.shift();if(id){const oldMesh=loaded.get(id);if(oldMesh){const [cx,cz]=id.split(',').map(Number);const fresh=build(cx,cz);showChunkMesh(id,fresh);disposeChunkMesh(oldMesh)}}if(!outlineRebuildQueue.length)outlineRebuildPending=false}
const crossEl=document.getElementById('cross');
const selectionModeButtons=[...document.querySelectorAll('[data-selection-mode]')];
function syncSelectionModeButtons(){selectionModeButtons.forEach(option=>{const active=option.dataset.selectionMode===settings.selectionMode;option.classList.toggle('active',active);option.setAttribute('aria-pressed',String(active))})}
selectionModeButtons.forEach(button=>button.addEventListener('click',()=>{settings.selectionMode=button.dataset.selectionMode;syncSelectionModeButtons();applySelectionStyle()}));
syncSelectionModeButtons();
const highlightColorButtons=[...document.querySelectorAll('[data-highlight-color]')];
function syncHighlightColorButtons(){highlightColorButtons.forEach(option=>{const active=option.dataset.highlightColor===settings.highlightColor;option.classList.toggle('active',active);option.setAttribute('aria-pressed',String(active))})}
highlightColorButtons.forEach(button=>button.addEventListener('click',()=>{settings.highlightColor=button.dataset.highlightColor;syncHighlightColorButtons();applySelectionStyle()}));
syncHighlightColorButtons();
const outlineColorButtons=[...document.querySelectorAll('[data-outline-color]')];
function syncOutlineColorButtons(){const mode=(settings.outlineColor||'#000000').toLowerCase()==='#ffffff'?'white':'black';outlineColorButtons.forEach(option=>{const active=option.dataset.outlineColor===mode;option.classList.toggle('active',active);option.setAttribute('aria-pressed',String(active))})}
outlineColorButtons.forEach(button=>button.addEventListener('click',()=>{settings.outlineColor=button.dataset.outlineColor==='white'?'#ffffff':'#000000';syncOutlineColorButtons();applySelectionStyle()}));
syncOutlineColorButtons();
const highlightOpacityEl=document.getElementById('highlightOpacity'),highlightOpacityVal=document.getElementById('highlightOpacityVal');
if(highlightOpacityEl){const applyOpacity=()=>{settings.highlightOpacity=Number(highlightOpacityEl.value);if(highlightOpacityVal)highlightOpacityVal.value=Math.round(settings.highlightOpacity*100)+'%';applySelectionStyle()};highlightOpacityEl.value=String(settings.highlightOpacity);applyOpacity();highlightOpacityEl.addEventListener('input',applyOpacity)}
const miningRadiusEl=document.getElementById('miningRadius'),miningRadiusVal=document.getElementById('miningRadiusVal');
if(miningRadiusEl){const applyMiningRadius=()=>{settings.miningRadius=Number(miningRadiusEl.value);if(miningRadiusVal)miningRadiusVal.value=settings.miningRadius+' blocks';miningUniforms.uCaveRadius.value=settings.miningRadius};miningRadiusEl.value=String(settings.miningRadius);applyMiningRadius();miningRadiusEl.addEventListener('input',applyMiningRadius)}
const miningHeightEl=document.getElementById('miningHeight'),miningHeightVal=document.getElementById('miningHeightVal');
if(miningHeightEl){const applyMiningHeight=()=>{settings.miningHeight=Number(miningHeightEl.value);if(miningHeightVal)miningHeightVal.value=settings.miningHeight+' blocks';miningUniforms.uCaveHeight.value=settings.miningHeight};miningHeightEl.value=String(settings.miningHeight);applyMiningHeight();miningHeightEl.addEventListener('input',applyMiningHeight)}
const autoTransButtons=[...document.querySelectorAll('[data-auto-transparency]')];
function applyAutoTransparency(enabled){
 settings.autoBlockTransparency=Boolean(enabled);
 autoTransButtons.forEach(btn=>{
  const active=(btn.dataset.autoTransparency==='on')===settings.autoBlockTransparency;
  btn.classList.toggle('active',active);
  btn.setAttribute('aria-pressed',String(active));
 });
 cachedOccludeKey='';
 updateCameraOcclusion();
}
autoTransButtons.forEach(btn=>btn.addEventListener('click',()=>applyAutoTransparency(btn.dataset.autoTransparency==='on')));
applyAutoTransparency(settings.autoBlockTransparency);
const transOpacityEl=document.getElementById('transparencyOpacity'),transOpacityVal=document.getElementById('transparencyOpacityVal');
if(transOpacityEl){const applyTransOpacity=()=>{const pct=Math.max(0,Math.min(100,Number(transOpacityEl.value)||0));settings.transparencyOpacity=pct;miningUniforms.uTransparencyOpacity.value=pct/100;cachedTransMeshKey='';if(transOpacityVal)transOpacityVal.value=pct+'%'};transOpacityEl.value=String(settings.transparencyOpacity??70);applyTransOpacity();transOpacityEl.addEventListener('input',applyTransOpacity)}
const transRadiusEl=document.getElementById('transparencyRadius'),transRadiusVal=document.getElementById('transparencyRadiusVal');
if(transRadiusEl){const applyTransRadius=()=>{const r=Math.max(1,Math.min(12,Number(transRadiusEl.value)||3));settings.transparencyRadius=r;miningUniforms.uTransparencyRadius.value=r;cachedTransMeshKey='';if(transRadiusVal)transRadiusVal.value=r+' blocks'};transRadiusEl.value=String(settings.transparencyRadius??3);applyTransRadius();transRadiusEl.addEventListener('input',applyTransRadius)}
const blockBreakDelayEl=document.getElementById('blockBreakDelay'),blockBreakDelayVal=document.getElementById('blockBreakDelayVal');
if(blockBreakDelayEl){const applyBreakDelay=()=>{const ms=Math.max(50,Math.min(600,Math.round((Number(blockBreakDelayEl.value)||260)/10)*10));settings.blockBreakDelay=ms;if(blockBreakDelayVal)blockBreakDelayVal.value=ms+' ms'};blockBreakDelayEl.value=String(settings.blockBreakDelay??260);applyBreakDelay();blockBreakDelayEl.addEventListener('input',applyBreakDelay)}
const cursorOutlineEl=document.getElementById('cursorOutline'),cursorOutlineVal=document.getElementById('cursorOutlineVal');
function applyCursorOutlineValue(rawVal){
 const w=Math.max(0,Math.min(10,Math.round((Number(rawVal)||0)*10)/10));
 settings.cursorOutline=w;
 document.documentElement.style.setProperty('--cursor-outline',w+'px');
 if(crossEl){crossEl.style.setProperty('--cursor-outline',w+'px');crossEl.classList.toggle('no-outline',w<=0)}
 if(cursorOutlineEl)cursorOutlineEl.value=String(w);
 if(cursorOutlineVal)cursorOutlineVal.value=(w<=0?'0':w.toFixed(1))+' px';
}
if(cursorOutlineEl){applyCursorOutlineValue(settings.cursorOutline??1);cursorOutlineEl.addEventListener('input',()=>applyCursorOutlineValue(cursorOutlineEl.value))}
const cursorSizeEl=document.getElementById('cursorSize'),cursorSizeVal=document.getElementById('cursorSizeVal');
if(cursorSizeEl){const applyCursorSize=(autoOutline=false)=>{const size=Math.max(6,Math.min(32,Number(cursorSizeEl.value)||12));settings.cursorSize=size;document.documentElement.style.setProperty('--cursor-size',size+'px');if(crossEl)crossEl.style.setProperty('--cursor-size',size+'px');if(cursorSizeVal)cursorSizeVal.value=size+' px';if(autoOutline)applyCursorOutlineValue(size/12)};cursorSizeEl.value=String(settings.cursorSize??12);applyCursorSize(false);cursorSizeEl.addEventListener('input',()=>applyCursorSize(true))}
const invertCursorEl=document.getElementById('invertCursor');
if(invertCursorEl){const applyInvertCursor=()=>{settings.invertCursor=Boolean(invertCursorEl.checked);if(crossEl)crossEl.classList.toggle('inverted',settings.invertCursor)};invertCursorEl.checked=Boolean(settings.invertCursor);applyInvertCursor();invertCursorEl.addEventListener('change',applyInvertCursor)}
const outlineWidthEl=document.getElementById('outlineWidth'),outlineWidthVal=document.getElementById('outlineWidthVal');
if(outlineWidthEl){const applyOutlineWidth=()=>{settings.outlineWidth=Number(outlineWidthEl.value);miningUniforms.uOutlineWidth.value=settings.outlineWidth;if(outlineWidthVal)outlineWidthVal.value=settings.outlineWidth.toFixed(2)};outlineWidthEl.value=String(settings.outlineWidth);applyOutlineWidth();outlineWidthEl.addEventListener('input',applyOutlineWidth);outlineWidthEl.addEventListener('change',rebuildLoadedChunks)}
const selectionWidthEl=document.getElementById('selectionWidth'),selectionWidthVal=document.getElementById('selectionWidthVal');
if(selectionWidthEl){const applySelectionWidth=()=>{settings.selectionWidth=Number(selectionWidthEl.value);if(selectionWidthVal)selectionWidthVal.value=settings.selectionWidth.toFixed(3);updateSelectionThickness()};selectionWidthEl.value=String(settings.selectionWidth);applySelectionWidth();selectionWidthEl.addEventListener('input',applySelectionWidth)}
bindRange('cameraFov','cameraFov','cameraFovVal','°');
bindRange('arrowTurn','arrowTurn','arrowTurnVal','×');
bindRange('speed','speed','speedVal','');
bindRange('chunkSpeed','chunkSpeed','chunkSpeedVal','');
bindRange('renderDistance','renderDistance','renderDistanceVal',' chunks');
bindRange('resolution','resolution','resolutionVal','%');
bindRange('cursorSensitivity','cursorSensitivity','cursorSensitivityVal','×');
document.addEventListener('keyup',e=>keys[e.code]=false);
renderer.domElement.addEventListener('wheel',e=>{
 if(!gameStarted||settingsOpen)return;
 e.preventDefault();
 const turnScale=Math.max(.25,Number(settings.arrowTurn)||1);
 if(e.deltaX)cameraTargetYaw+=Math.max(-120,Math.min(120,e.deltaX))*.0022*turnScale;
 if(e.deltaY)cameraTargetPitch=Math.max(.45,Math.min(Math.PI/2,cameraTargetPitch-Math.max(-120,Math.min(120,e.deltaY))*.0016*turnScale));
},{passive:false});
let cursorX=innerWidth/2,cursorY=innerHeight/2,prevPtrX=null,prevPtrY=null;
function syncCursorFromScreenPos(x,y){
 cursorX=Math.max(0,Math.min(innerWidth,x));
 cursorY=Math.max(0,Math.min(innerHeight,y));
 const r=renderer.domElement.getBoundingClientRect();
 mouseNDC.set(((cursorX-r.left)/r.width)*2-1,-((cursorY-r.top)/r.height)*2+1);
 if(crossEl){crossEl.style.left=cursorX+'px';crossEl.style.top=cursorY+'px'}
}
function moveCursorByPointer(e,resetPrev=false){
 const sens=Math.max(.2,Math.min(3,Number(settings.cursorSensitivity)||1));
 if(Math.abs(sens-1)<.001){
  prevPtrX=e.clientX;prevPtrY=e.clientY;
  syncCursorFromScreenPos(e.clientX,e.clientY);
  return;
 }
 if(resetPrev||prevPtrX===null||prevPtrY===null){
  prevPtrX=e.clientX;prevPtrY=e.clientY;
  syncCursorFromScreenPos(cursorX,cursorY);
  return;
 }
 const dx=(e.clientX-prevPtrX)*sens;
 const dy=(e.clientY-prevPtrY)*sens;
 prevPtrX=e.clientX;prevPtrY=e.clientY;
 syncCursorFromScreenPos(cursorX+dx,cursorY+dy);
}
renderer.domElement.addEventListener('pointerdown',e=>{
 if(settingsOpen||!gameStarted)return;
 moveCursorByPointer(e,e.pointerType!=='mouse');
 if(e.pointerType==="mouse"){
  e.preventDefault();
  if(e.button===0){isMiningHeld=true;edit(false);nextHoldMineAt=performance.now()+Math.max(50,Number(settings.blockBreakDelay)||260)}
  else if(e.button===2)edit(true);
  return;
 }
 dragging=true;dragMoved=false;lastPointerX=e.clientX;lastPointerY=e.clientY;
 renderer.domElement.setPointerCapture(e.pointerId);
});
renderer.domElement.addEventListener('pointermove',e=>{
 moveCursorByPointer(e,false);
});
renderer.domElement.addEventListener('pointerup',e=>{
 moveCursorByPointer(e,false);if(e.button===0)isMiningHeld=false;if(!dragging)return;dragging=false;
 if(!dragMoved&&!settingsOpen&&e.pointerType!=="mouse")edit(false);
});
renderer.domElement.addEventListener('pointercancel',()=>{dragging=false;isMiningHeld=false});
addEventListener('blur',()=>{isMiningHeld=false});
renderer.domElement.addEventListener('contextmenu',e=>e.preventDefault());
// Shared voxel-world collision and support queries. Terrain and edits use the same block() data.
function playerCollidesAt(px,py,pz){
 const eps=1e-5,minX=Math.floor(px-PLAYER_RADIUS),maxX=Math.floor(px+PLAYER_RADIUS-eps);
 const minY=Math.floor(py-PLAYER_BOTTOM+eps),maxY=Math.floor(py+PLAYER_TOP-eps);
 const minZ=Math.floor(pz-PLAYER_RADIUS),maxZ=Math.floor(pz+PLAYER_RADIUS-eps);
 for(let x=minX;x<=maxX;x++)for(let y=minY;y<=maxY;y++)for(let z=minZ;z<=maxZ;z++){
  if(block(x,y,z)!==null)return true;
 }
 return false;
}
function groundTopAt(px,pz,maxSupportY){
 let top=MIN_Y;
 const r=PLAYER_RADIUS*.82;
 const capped=typeof maxSupportY==='number'&&Number.isFinite(maxSupportY);
 const maxBlockY=capped?Math.floor(maxSupportY-1e-4):MAX;
 for(const [ox,oz] of groundProbeOffsets){
  const sx=ox*r,sz=oz*r;
  const x=Math.floor(px+sx),z=Math.floor(pz+sz);
  let y=Math.min(MAX,Math.max(height(x,z),columnEditTops.get(x+','+z)??MIN_Y-1));
  if(capped)y=Math.min(y,maxBlockY);
  while(y>=MIN_Y&&block(x,y,z)===null)y--;
  if(y>=MIN_Y)top=Math.max(top,y+1);
 }
 return top;
}
function cachedGroundTopAt(px,pz,maxSupportY){
 const r=PLAYER_RADIUS*.82;
 const capKey=typeof maxSupportY==='number'&&Number.isFinite(maxSupportY)?Math.floor(maxSupportY-1e-4):'sky';
 const signature=capKey+':'+groundProbeOffsets.map(([ox,oz])=>Math.floor(px+ox*r)+','+Math.floor(pz+oz*r)).join(';');
 if(groundProbeDirty||signature!==groundProbeSignature){
  cachedGroundTop=groundTopAt(px,pz,maxSupportY);groundProbeSignature=signature;groundProbeDirty=false;
 }
 return cachedGroundTop;
}
const gpPrevButtons=new Map();
let gpMoveX=0,gpMoveY=0,gpJumpHeld=false,gpDownHeld=false,gpMineHeld=false,gpPlaceHeld=false,nextGpPlaceAt=0;
function applyRadialDeadzone(x,y,dz=.18){
 const mag=Math.hypot(x,y);
 if(mag<dz)return [0,0];
 const scaled=Math.min(1,(mag-dz)/(1-dz));
 return [(x/mag)*scaled,(y/mag)*scaled];
}
function gpPressed(gp,idx,threshold=.35){
 const b=gp.buttons&&gp.buttons[idx];
 if(!b)return false;
 return b.pressed||(typeof b.value==='number'&&b.value>threshold);
}
function gpJustPressed(gp,key,idx,threshold=.35){
 const now=gpPressed(gp,idx,threshold);
 const prev=gpPrevButtons.get(key)||false;
 gpPrevButtons.set(key,now);
 return now&&!prev;
}
const gpCursorEl=document.getElementById('gpCursor');
let gpCursorX=innerWidth/2,gpCursorY=innerHeight/2,gpCursorVisible=false,gpCursorConnected=false;
let gpHoverEl=null,gpGrabbedRange=null,gpNavRepeatAt=0,gpAdjustRepeatAt=0;
function setGpHover(el){
 if(gpHoverEl===el)return;
 if(gpHoverEl)gpHoverEl.classList.remove('gp-hover');
 gpHoverEl=el;
 if(gpHoverEl)gpHoverEl.classList.add('gp-hover');
}
function releaseGpGrab(){
 if(gpGrabbedRange){
  gpGrabbedRange.classList.remove('gp-grabbed');
  gpGrabbedRange.dispatchEvent(new Event('change',{bubbles:true}));
  gpGrabbedRange=null;
 }
 if(gpCursorEl)gpCursorEl.classList.remove('gp-grabbing');
}
function hideGpCursor(){
 releaseGpGrab();
 setGpHover(null);
 gpCursorVisible=false;
 if(gpCursorEl)gpCursorEl.style.display='none';
}
function showGpCursorAtPanelCenter(){
 if(!panel||!settingsOpen)return;
 const r=panel.getBoundingClientRect();
 if(!r.width||!r.height)return;
 gpCursorX=r.left+r.width*.5;
 gpCursorY=r.top+Math.min(r.height*.32,120);
 gpCursorVisible=true;
 if(gpCursorEl){
  gpCursorEl.style.display='block';
  gpCursorEl.style.transform=`translate(${Math.round(gpCursorX-3)}px,${Math.round(gpCursorY-2)}px)`;
 }
 updateGpSettingsHover();
}
function getGpSettingsControls(){
 if(!panel)return [];
 return [...panel.querySelectorAll('button, input[type=range], input[type=checkbox]')].filter(el=>{
  const r=el.getBoundingClientRect();
  return r.width>0&&r.height>0;
 });
}
function resolveGpControlAt(x,y){
 if(!panel)return null;
 let el=document.elementFromPoint(x,y);
 if(!el||!panel.contains(el))return null;
 const direct=el.closest('button, input[type=range], input[type=checkbox]');
 if(direct&&panel.contains(direct))return direct;
 const lbl=el.closest('label');
 if(lbl&&panel.contains(lbl)){
  const inner=lbl.querySelector('input[type=range], input[type=checkbox], button');
  if(inner)return inner;
 }
 return null;
}
function updateGpSettingsHover(){
 if(!settingsOpen||!gpCursorVisible){setGpHover(null);return}
 setGpHover(resolveGpControlAt(gpCursorX,gpCursorY));
}
function moveGpCursorToControl(el){
 if(!el||!panel)return;
 el.scrollIntoView({block:'nearest'});
 const r=el.getBoundingClientRect();
 const pr=panel.getBoundingClientRect();
 gpCursorX=Math.max(pr.left+8,Math.min(pr.right-8,r.left+r.width*.5));
 gpCursorY=Math.max(pr.top+8,Math.min(pr.bottom-8,r.top+r.height*.5));
 gpCursorVisible=true;
 if(gpCursorEl){
  gpCursorEl.style.display='block';
  gpCursorEl.style.transform=`translate(${Math.round(gpCursorX-3)}px,${Math.round(gpCursorY-2)}px)`;
 }
 setGpHover(el);
}
function applyGpRangeValue(el,nextVal){
 const min=Number(el.min)||0,max=Number(el.max)||100;
 const step=Number(el.step)||1;
 const clamped=Math.max(min,Math.min(max,nextVal));
 const snapped=Math.round((clamped-min)/step)*step+min;
 const decimals=(String(step).split('.')[1]||'').length;
 const finalVal=Number(Math.max(min,Math.min(max,snapped)).toFixed(decimals));
 if(Number(el.value)!==finalVal){
  el.value=String(finalVal);
  el.dispatchEvent(new Event('input',{bubbles:true}));
 }
}
function setGpRangeFromCursorX(el){
 const r=el.getBoundingClientRect();
 if(r.width<=0)return;
 const frac=Math.max(0,Math.min(1,(gpCursorX-r.left)/r.width));
 const min=Number(el.min)||0,max=Number(el.max)||100;
 applyGpRangeValue(el,min+(max-min)*frac);
}
function activateGpHovered(){
 if(!gpHoverEl)return;
 if(gpHoverEl.tagName==='BUTTON'){
  gpHoverEl.click();
  updateGpSettingsHover();
 }else if(gpHoverEl.type==='checkbox'){
  gpHoverEl.checked=!gpHoverEl.checked;
  gpHoverEl.dispatchEvent(new Event('change',{bubbles:true}));
 }else if(gpHoverEl.type==='range'){
  if(gpGrabbedRange===gpHoverEl){
   releaseGpGrab();
  }else{
   releaseGpGrab();
   gpGrabbedRange=gpHoverEl;
   gpGrabbedRange.classList.add('gp-grabbed');
   if(gpCursorEl)gpCursorEl.classList.add('gp-grabbing');
   setGpRangeFromCursorX(gpGrabbedRange);
  }
 }
}
function clearGamepadState(){
 gpMoveX=0;gpMoveY=0;gpJumpHeld=false;gpDownHeld=false;gpMineHeld=false;gpPlaceHeld=false;
 gpCursorConnected=false;
 gpPrevButtons.clear();
 hideGpCursor();
}
addEventListener('gamepaddisconnected',clearGamepadState);
addEventListener('blur',clearGamepadState);
if(panel){
 panel.addEventListener('pointermove',e=>{
  if(e.pointerType==='mouse'&&gpCursorVisible&&!gpGrabbedRange)hideGpCursor();
 });
}
function updateGamepad(dt,now){
 if(typeof navigator==='undefined'||typeof navigator.getGamepads!=='function')return;
 let pads;
 try{pads=navigator.getGamepads()}catch{return}
 let gp=null;
 if(pads)for(let i=0;i<pads.length;i++){if(pads[i]&&pads[i].connected){gp=pads[i];break}}
 if(!gp){gpMoveX=0;gpMoveY=0;gpJumpHeld=false;gpDownHeld=false;gpMineHeld=false;gpPlaceHeld=false;gpCursorConnected=false;return}
 gpCursorConnected=true;
 const safeDt=Math.min(Math.max(dt,0),.05);
 const id=gp.index??0;
 // Start screen: A or Start launches the game once loaded.
 const btnAJust=gpJustPressed(gp,id+':0',0);
 const btnBJust=gpJustPressed(gp,id+':1',1);
 const btnXJust=gpJustPressed(gp,id+':2',2);
 const btnYJust=gpJustPressed(gp,id+':3',3);
 const btnL1Just=gpJustPressed(gp,id+':4',4);
 const btnR1Just=gpJustPressed(gp,id+':5',5);
 const btnSelectJust=gpJustPressed(gp,id+':8',8);
 const btnStartJust=gpJustPressed(gp,id+':9',9);
 const btnR3Just=gpJustPressed(gp,id+':11',11);
 const l2Now=gpPressed(gp,6,.35),l2Prev=gpPrevButtons.get(id+':6')||false;gpPrevButtons.set(id+':6',l2Now);
 const r2Now=gpPressed(gp,7,.35),r2Prev=gpPrevButtons.get(id+':7')||false;gpPrevButtons.set(id+':7',r2Now);
 if(!gameStarted){
  gpMoveX=0;gpMoveY=0;gpJumpHeld=false;gpDownHeld=false;gpMineHeld=false;gpPlaceHeld=false;
  if(gameReady&&(btnAJust||btnStartJust))playButton.onclick();
  return;
 }
 // Select / Start toggle settings; B releases slider grab first, otherwise goes back / closes settings.
 if(btnSelectJust||btnStartJust){
  toggleSettings();
  gpMoveX=0;gpMoveY=0;gpJumpHeld=false;gpDownHeld=false;gpMineHeld=false;gpPlaceHeld=false;
  return;
 }
 if(settingsOpen&&btnBJust){
  if(gpGrabbedRange){releaseGpGrab();return}
  toggleSettings();
  gpMoveX=0;gpMoveY=0;gpJumpHeld=false;gpDownHeld=false;gpMineHeld=false;gpPlaceHeld=false;
  return;
 }
 const [lx,ly]=applyRadialDeadzone(gp.axes[0]||0,gp.axes[1]||0,.18);
 const [rx,ry]=applyRadialDeadzone(gp.axes[2]||0,gp.axes[3]||0,.18);
 if(settingsOpen){
  gpMoveX=0;gpMoveY=0;gpJumpHeld=false;gpDownHeld=false;gpMineHeld=false;gpPlaceHeld=false;
  const moveX=Math.abs(lx)>=Math.abs(rx)?lx:rx;
  const moveY=Math.abs(ly)>=Math.abs(ry)?ly:ry;
  const dUp=gpPressed(gp,12),dDown=gpPressed(gp,13),dLeft=gpPressed(gp,14),dRight=gpPressed(gp,15);
  if(!gpCursorVisible&&(Math.abs(moveX)>.05||Math.abs(moveY)>.05||dUp||dDown||dLeft||dRight||btnAJust)){
   showGpCursorAtPanelCenter();
  }
  if(panel&&(Math.abs(moveX)>.01||Math.abs(moveY)>.01)){
   const pr=panel.getBoundingClientRect();
   const speed=420*safeDt;
   gpCursorX=Math.max(pr.left+6,Math.min(pr.right-6,gpCursorX+moveX*speed));
   gpCursorY=Math.max(pr.top+6,Math.min(pr.bottom-6,gpCursorY+moveY*speed));
   // Auto-scroll Settings when the virtual cursor nears the top or bottom edge.
   const edge=40;
   if(gpCursorY<pr.top+edge&&moveY<0)panel.scrollTop+=moveY*380*safeDt;
   else if(gpCursorY>pr.bottom-edge&&moveY>0)panel.scrollTop+=moveY*380*safeDt;
   if(gpCursorEl){
    gpCursorEl.style.display='block';
    gpCursorEl.style.transform=`translate(${Math.round(gpCursorX-3)}px,${Math.round(gpCursorY-2)}px)`;
   }
   if(gpGrabbedRange){
    setGpRangeFromCursorX(gpGrabbedRange);
   }else{
    updateGpSettingsHover();
   }
  }
  // D-Pad Up / Down jumps between interactive controls cleanly.
  if((dUp||dDown)&&now>=gpNavRepeatAt){
   const controls=getGpSettingsControls();
   if(controls.length){
    releaseGpGrab();
    let idx=gpHoverEl?controls.indexOf(gpHoverEl):-1;
    if(idx<0)idx=dDown?0:controls.length-1;
    else idx=(idx+(dDown?1:-1)+controls.length)%controls.length;
    moveGpCursorToControl(controls[idx]);
   }
   gpNavRepeatAt=now+(gpNavRepeatAt===0?240:130);
  }else if(!dUp&&!dDown){
   gpNavRepeatAt=0;
  }
  // D-Pad Left / Right adjusts the hovered slider or steps between buttons in a group.
  if((dLeft||dRight)&&now>=gpAdjustRepeatAt){
   const target=gpGrabbedRange||gpHoverEl;
   if(target&&target.type==='range'){
    const step=Number(target.step)||1;
    const dir=dRight?1:-1;
    applyGpRangeValue(target,Number(target.value)+dir*step);
    gpAdjustRepeatAt=now+(gpAdjustRepeatAt===0?220:70);
   }else if(target&&target.tagName==='BUTTON'){
    const row=target.parentElement;
    const rowBtns=row?[...row.querySelectorAll('button')]:[];
    const bi=rowBtns.indexOf(target);
    if(rowBtns.length>1&&bi>=0){
     const next=rowBtns[(bi+(dRight?1:-1)+rowBtns.length)%rowBtns.length];
     next.click();
     moveGpCursorToControl(next);
    }
    gpAdjustRepeatAt=now+220;
   }
  }else if(!dLeft&&!dRight){
   gpAdjustRepeatAt=0;
  }
  if(btnAJust)activateGpHovered();
  return;
 }
 // Left joystick -> player movement (camera-relative).
 gpMoveX=lx;
 gpMoveY=ly;
 // Right joystick -> cursor movement (scaled by Cursor sensitivity).
 if(rx!==0||ry!==0){
  const sens=Math.max(.2,Math.min(3,Number(settings.cursorSensitivity)||1));
  const cursorSpeed=520*sens*safeDt;
  syncCursorFromScreenPos(cursorX+rx*cursorSpeed,cursorY+ry*cursorSpeed);
 }
 // R1 or R3 -> recenter cursor.
 if(btnR1Just||btnR3Just)syncCursorFromScreenPos(innerWidth/2,innerHeight/2);
 // D-Pad -> camera turn/pitch (matching Arrow keys).
 const turnScale=Math.max(.25,Number(settings.arrowTurn)||1);
 if(gpPressed(gp,14))cameraTargetYaw-=1.65*turnScale*safeDt;
 if(gpPressed(gp,15))cameraTargetYaw+=1.65*turnScale*safeDt;
 if(gpPressed(gp,12))cameraTargetPitch=Math.min(Math.PI/2,cameraTargetPitch+1.05*turnScale*safeDt);
 if(gpPressed(gp,13))cameraTargetPitch=Math.max(.45,cameraTargetPitch-1.35*turnScale*safeDt);
 // A -> Jump / Double-tap A to toggle Fly / Fly up; B -> Fly down; L1 -> Toggle Fly.
 if(btnAJust)handleJumpTap(now);
 gpJumpHeld=gpPressed(gp,0);
 gpDownHeld=gpPressed(gp,1);
 if(btnL1Just)toggleFly();
 // X -> Toggle Light (L); Y -> Toggle Mining Mode (M).
 if(btnXJust)togglePlayerLight();
 if(btnYJust)toggleMiningMode();
 // L2 -> Mine block (tap + hold); R2 -> Place block (tap + hold).
 gpMineHeld=l2Now;
 if(l2Now&&!l2Prev){edit(false);nextHoldMineAt=now+Math.max(50,Number(settings.blockBreakDelay)||260)}
 gpPlaceHeld=r2Now;
 if(r2Now&&!r2Prev){edit(true);nextGpPlaceAt=now+Math.max(50,Number(settings.blockBreakDelay)||260)}
}
const forwardVec=new THREE.Vector3(),rightVec=new THREE.Vector3(),moveVec=new THREE.Vector3();
function updatePlayer(dt){
 const forward=forwardVec.set(-Math.sin(yaw),0,-Math.cos(yaw));
 const right=rightVec.set(Math.cos(yaw),0,-Math.sin(yaw));
 const move=moveVec.set(0,0,0);
 if(keys.KeyW)move.add(forward);if(keys.KeyS)move.sub(forward);if(keys.KeyD)move.add(right);if(keys.KeyA)move.sub(right);
 if(gpMoveX!==0||gpMoveY!==0){
  move.addScaledVector(right,gpMoveX);
  move.addScaledVector(forward,-gpMoveY);
 }
 const moveLen=move.length();
 if(moveLen>1e-4){
  playerTargetFacingYaw=Math.atan2(move.x,move.z);
  const strength=Math.min(1,moveLen);
  const stepDist=(fly?settings.speed*2:settings.speed)*strength*dt;
  move.multiplyScalar(stepDist/moveLen);
 }
 const nx=player.x+move.x,nz=player.z+move.z;
 const prevX=player.x,prevZ=player.z;
 // Resolve horizontal movement independently against the exact edited voxel world.
 if(move.x!==0&&!playerCollidesAt(nx,player.y,player.z))player.x=nx;
 if(move.z!==0&&!playerCollidesAt(player.x,player.y,nz))player.z=nz;
 playerMoveSpeed=dt>0?Math.hypot(player.x-prevX,player.z-prevZ)/dt:0;
 const facingDelta=Math.atan2(Math.sin(playerTargetFacingYaw-playerFacingYaw),Math.cos(playerTargetFacingYaw-playerFacingYaw));
 playerFacingYaw+=facingDelta*(1-Math.exp(-14*Math.min(dt,.05)));
 if(fly){
  let vertical=((keys.Space||gpJumpHeld)?1:0)-((keys.ShiftLeft||keys.ShiftRight||gpDownHeld)?1:0);
  if(vertical!==0){
   const ny=player.y+vertical*settings.speed*2*dt;
   if(!playerCollidesAt(player.x,ny,player.z))player.y=ny;
  }
  vy=0;grounded=false;
  return;
 }
 if((keys.Space||gpJumpHeld)&&grounded){vy=8;grounded=false}
 vy-=22*dt;
 const prevFeet=player.y-PLAYER_BOTTOM;
 const ny=player.y+vy*dt,ground=cachedGroundTopAt(player.x,player.z,prevFeet+.08)+PLAYER_BOTTOM;
 if(vy<=0&&ny<=ground){player.y=ground;vy=0;grounded=true}
 else if(vy>0&&!playerCollidesAt(player.x,ny,player.z)){player.y=ny;grounded=false}
 else if(vy>0){vy=0;grounded=false}
 else {player.y=ny;grounded=false}
}
let last=performance.now(),lastRenderedFrame=0,fpsStart=last,fpsFrames=0,fps=0,lastStatsUpdate=0;function frame(now){const frameInterval=settings.maxFps>0?1000/settings.maxFps:0;if(frameInterval&&lastRenderedFrame&&now-lastRenderedFrame+0.25<frameInterval){requestAnimationFrame(frame);return}let dt=Math.min((now-last)/1000,.05);last=now;lastRenderedFrame=now;updateGamepad(dt,now);if(gameStarted){if(!settingsOpen)updatePlayer(dt);else playerMoveSpeed=0;const holdRepeat=Math.max(50,Math.round((Number(settings.blockBreakDelay)||260)*.65));if((isMiningHeld||gpMineHeld)&&!settingsOpen&&now>=nextHoldMineAt){edit(false);nextHoldMineAt=now+holdRepeat}if(gpPlaceHeld&&!settingsOpen&&now>=nextGpPlaceAt){edit(true);nextGpPlaceAt=now+Math.max(70,holdRepeat)}}else playerMoveSpeed=0;updateBreakParticles(dt);if(playerModel)playerModel.update(dt,playerMoveSpeed,grounded,fly);smoothArrowCamera(dt);updateCamera(dt);updateCameraOcclusion(dt);updateLightingSystem(dt,now/1000);updateChunks(now);processChunkQueue();if(!gameReady){
 // Load a small 5x5 player core first; visible terrain streams in while playing.
 const total=25;
 let ready=0;
 const cx=Math.floor(player.x/CH),cz=Math.floor(player.z/CH);
 for(let dx=-2;dx<=2;dx++)for(let dz=-2;dz<=2;dz++)if(loaded.has((cx+dx)+','+(cz+dz)))ready++;
 const pct=Math.floor(ready/total*100);
 loadStatus.textContent='Loading world… '+pct+'% ('+ready+'/'+total+' chunks)';
 if(ready===total){gameReady=true;loadStatus.textContent='World ready';playButton.disabled=false;playButton.textContent='PLAY GAME (A)'}
}processOutlineRebuildQueue();if(gameStarted)updateSelection(now);fpsFrames++;if(now-fpsStart>=500){fps=Math.round(fpsFrames*1000/(now-fpsStart));fpsFrames=0;fpsStart=now;}if(now-lastStatsUpdate>=100){lastStatsUpdate=now;stats.textContent='XYZ '+player.x.toFixed(1)+' / '+player.y.toFixed(1)+' / '+player.z.toFixed(1)+' · FPS '+fps}renderer.render(scene,camera);requestAnimationFrame(frame)}player.y=groundTopAt(0,0)+PLAYER_BOTTOM;updateCamera();updateChunks();requestAnimationFrame(frame);
addEventListener('resize',()=>{applyFov();applyResolution()});
