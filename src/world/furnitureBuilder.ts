import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { SECOND_FLOOR_Y, STAIR_BOTTOM_Z, STAIR_TOP_Z } from './houseLayout';

const _invRootMat = new THREE.Matrix4();
const _tmpVertexColor = new THREE.Color();

export interface NormalizeMergeOptions {
  preserveColor?: boolean;
  keepIndex?: boolean;
}

/**
 * Stamps a uniform linear RGB `color` attribute onto a normalized BufferGeometry
 * so multiple differently colored meshes can share one `vertexColors: true` Material.
 */
export function stampVertexColor(
  geo: THREE.BufferGeometry,
  colorOrHex: number | THREE.Color,
): THREE.BufferGeometry {
  const pos = geo.getAttribute('position');
  const count = pos.count;
  if (typeof colorOrHex === 'number') {
    _tmpVertexColor.setHex(colorOrHex);
  } else {
    _tmpVertexColor.copy(colorOrHex);
  }
  const r = _tmpVertexColor.r;
  const g = _tmpVertexColor.g;
  const b = _tmpVertexColor.b;
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    colors[i * 3] = r;
    colors[i * 3 + 1] = g;
    colors[i * 3 + 2] = b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}

function flipTriangleWinding(geo: THREE.BufferGeometry): void {
  const index = geo.index;
  if (index !== null) {
    for (let i = 0; i + 2 < index.count; i += 3) {
      const b = index.getX(i + 1);
      index.setX(i + 1, index.getX(i + 2));
      index.setX(i + 2, b);
    }
    index.needsUpdate = true;
    return;
  }
  const pos = geo.getAttribute('position');
  if (!pos) return;
  const attrs = Object.values(geo.attributes) as THREE.BufferAttribute[];
  for (const attr of attrs) {
    const itemSize = attr.itemSize;
    const arr = attr.array as Float32Array;
    for (let i = 0; i + 2 < pos.count; i += 3) {
      const o1 = (i + 1) * itemSize;
      const o2 = (i + 2) * itemSize;
      for (let k = 0; k < itemSize; k++) {
        const tmp = arr[o1 + k];
        arr[o1 + k] = arr[o2 + k];
        arr[o2 + k] = tmp;
      }
    }
    attr.needsUpdate = true;
  }
}

/**
 * Normalizes a BufferGeometry for safe merging across mixed Three.js primitives:
 * optionally converts indexed -> non-indexed (disposing the original if converted),
 * ensures `normal` and `uv` (and `color` when `preserveColor` is set) exist, and
 * strips mismatched extra attributes.
 */
export function normalizeForMerge(
  geo: THREE.BufferGeometry,
  options?: NormalizeMergeOptions,
): THREE.BufferGeometry {
  const preserveColor = options?.preserveColor ?? false;
  const keepIndex = options?.keepIndex ?? false;
  let out = geo;
  if (!keepIndex && out.index !== null) {
    out = out.toNonIndexed();
    geo.dispose();
  }
  if (!out.getAttribute('normal')) {
    out.computeVertexNormals();
  }
  const pos = out.getAttribute('position');
  if (pos && !out.getAttribute('uv')) {
    out.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(pos.count * 2), 2));
  }
  if (preserveColor && pos && !out.getAttribute('color')) {
    const white = new Float32Array(pos.count * 3);
    white.fill(1);
    out.setAttribute('color', new THREE.BufferAttribute(white, 3));
  }
  for (const attrName of Object.keys(out.attributes)) {
    if (
      attrName !== 'position' &&
      attrName !== 'normal' &&
      attrName !== 'uv' &&
      !(preserveColor && attrName === 'color')
    ) {
      out.deleteAttribute(attrName);
    }
  }
  return out;
}

/**
 * Merges pre-normalized BufferGeometries into one geometry and disposes all temporary inputs.
 */
export function mergeAndDispose(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  if (geos.length === 1) {
    return geos[0];
  }
  const merged = mergeGeometries(geos, false);
  for (let i = 0; i < geos.length; i++) {
    geos[i].dispose();
  }
  if (!merged) {
    throw new Error('mergeGeometries returned null after normalizeForMerge');
  }
  return merged;
}

/**
 * Batches static THREE.Mesh descendants inside `root` by
 * (Material, castShadow, receiveShadow, renderOrder) into `root`'s local coordinate space.
 * Preserves exact shadow flags, skips cloning/de-indexing on 1-mesh buckets, keeps pure-indexed
 * buckets indexed, preserves vertex colors, respects hidden ancestor groups, and protects
 * shared geometries still referenced by retained/excluded meshes.
 */
export function batchGroupMeshes(
  root: THREE.Group,
  exclude?: Set<THREE.Object3D>,
): THREE.Group {
  root.updateMatrixWorld(true);
  _invRootMat.copy(root.matrixWorld).invert();

  interface BucketItem {
    node: THREE.Mesh;
    relMat: THREE.Matrix4;
  }

  const buckets = new Map<
    string,
    {
      mat: THREE.Material;
      items: BucketItem[];
      castShadow: boolean;
      receiveShadow: boolean;
      renderOrder: number;
    }
  >();
  const retainedGeos = new Set<THREE.BufferGeometry>();
  const sourceGeosToDispose = new Set<THREE.BufferGeometry>();
  const toRemove: THREE.Mesh[] = [];

  const markSubtreeRetained = (node: THREE.Object3D) => {
    node.traverse((obj) => {
      if (
        obj instanceof THREE.Mesh ||
        obj instanceof THREE.Points ||
        obj instanceof THREE.LineSegments
      ) {
        if (obj.geometry) retainedGeos.add(obj.geometry);
      }
    });
  };

  const collect = (node: THREE.Object3D) => {
    if (node !== root && exclude && exclude.has(node)) {
      markSubtreeRetained(node);
      return;
    }
    if (node !== root && !node.visible) {
      markSubtreeRetained(node);
      return;
    }
    for (let i = 0; i < node.children.length; i++) {
      collect(node.children[i]);
    }
    if (node !== root && node instanceof THREE.Mesh) {
      if (node instanceof THREE.InstancedMesh || Array.isArray(node.material)) {
        retainedGeos.add(node.geometry);
        return;
      }
      const mat = node.material as THREE.Material;
      const relMat = new THREE.Matrix4().multiplyMatrices(_invRootMat, node.matrixWorld);
      const key = `${mat.uuid}:${node.castShadow ? 1 : 0}:${node.receiveShadow ? 1 : 0}:${node.renderOrder}`;
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = {
          mat,
          items: [],
          castShadow: node.castShadow,
          receiveShadow: node.receiveShadow,
          renderOrder: node.renderOrder,
        };
        buckets.set(key, bucket);
      }
      bucket.items.push({ node, relMat });
    }
  };

  collect(root);

  const mergedMeshes: THREE.Mesh[] = [];
  for (const bucket of buckets.values()) {
    if (bucket.items.length === 1) {
      const { node, relMat } = bucket.items[0];
      retainedGeos.add(node.geometry);
      if (node.parent !== root && node.children.length === 0) {
        node.removeFromParent();
        relMat.decompose(node.position, node.quaternion, node.scale);
        root.add(node);
      }
      continue;
    }

    const preserveColor =
      Boolean((bucket.mat as THREE.MeshStandardMaterial).vertexColors) ||
      bucket.items.some((it) => Boolean(it.node.geometry.getAttribute('color')));
    const allIndexed = bucket.items.every((it) => it.node.geometry.index !== null);
    const geos: THREE.BufferGeometry[] = [];

    for (const { node, relMat } of bucket.items) {
      const srcGeo = node.geometry;
      sourceGeosToDispose.add(srcGeo);
      const tempGeo = allIndexed
        ? srcGeo.clone()
        : srcGeo.index !== null
          ? srcGeo.toNonIndexed()
          : srcGeo.clone();
      const norm = normalizeForMerge(tempGeo, { preserveColor, keepIndex: allIndexed });
      norm.applyMatrix4(relMat);
      if (relMat.determinant() < 0) {
        flipTriangleWinding(norm);
      }
      geos.push(norm);
      toRemove.push(node);
    }

    const mergedGeo = mergeAndDispose(geos);
    mergedGeo.computeBoundingSphere();
    const mergedMesh = new THREE.Mesh(mergedGeo, bucket.mat);
    mergedMesh.castShadow = bucket.castShadow;
    mergedMesh.receiveShadow = bucket.receiveShadow;
    mergedMesh.renderOrder = bucket.renderOrder;
    mergedMeshes.push(mergedMesh);
  }

  for (const obj of toRemove) {
    if (obj.children.length > 0 && obj.parent) {
      obj.updateMatrixWorld(true);
      for (let i = obj.children.length - 1; i >= 0; i--) {
        obj.parent.attach(obj.children[i]);
      }
    }
    obj.parent?.remove(obj);
  }

  const pruneEmptyGroups = (node: THREE.Object3D) => {
    for (let i = node.children.length - 1; i >= 0; i--) {
      const child = node.children[i];
      if (exclude && exclude.has(child)) continue;
      if (!child.visible) continue;
      pruneEmptyGroups(child);
      if (child instanceof THREE.Group && child.children.length === 0) {
        node.remove(child);
      }
    }
  };
  pruneEmptyGroups(root);

  for (const srcGeo of sourceGeosToDispose) {
    if (!retainedGeos.has(srcGeo)) {
      srcGeo.dispose();
    }
  }

  for (const mergedMesh of mergedMeshes) {
    root.add(mergedMesh);
  }

  return root;
}

export interface InteractiveLampRig {
  id: string;
  label: string;
  roomName: string;
  group: THREE.Group;
  hitProxy: THREE.Mesh;
  pointLight: THREE.PointLight;
  emissiveMaterials: THREE.MeshStandardMaterial[];
  isOn: boolean;
}

export interface SharedFurnitureMaterials {
  darkWood: THREE.MeshStandardMaterial;
  cherryWood: THREE.MeshStandardMaterial;
  oakWood: THREE.MeshStandardMaterial;
  whiteTrim: THREE.MeshStandardMaterial;
  plushSofa: THREE.MeshStandardMaterial;
  pillowAccent: THREE.MeshStandardMaterial;
  brassMetal: THREE.MeshStandardMaterial;
  darkSteel: THREE.MeshStandardMaterial;
  stoneCounter: THREE.MeshStandardMaterial;
  bedQuilt: THREE.MeshStandardMaterial;
  mattressLinen: THREE.MeshStandardMaterial;
  ceramicWhite: THREE.MeshStandardMaterial;
  foliageGreen: THREE.MeshStandardMaterial;
  contactShadowMat: THREE.MeshBasicMaterial;
}

export function createFurnitureMaterials(
  woodTex: THREE.CanvasTexture,
  woodBump: THREE.CanvasTexture,
  shadowTex: THREE.CanvasTexture,
): SharedFurnitureMaterials {
  return {
    darkWood: new THREE.MeshStandardMaterial({
      color: 0x261a14,
      roughness: 0.44,
      metalness: 0.08,
      bumpMap: woodBump,
      bumpScale: 0.015,
    }),
    cherryWood: new THREE.MeshStandardMaterial({
      color: 0x3b1f16,
      roughness: 0.38,
      metalness: 0.1,
      bumpMap: woodBump,
      bumpScale: 0.015,
    }),
    oakWood: new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: woodTex,
      bumpMap: woodBump,
      bumpScale: 0.02,
      roughness: 0.52,
      metalness: 0.06,
    }),
    whiteTrim: new THREE.MeshStandardMaterial({
      color: 0xd8d5ce,
      roughness: 0.62,
      metalness: 0.04,
    }),
    plushSofa: new THREE.MeshStandardMaterial({
      color: 0x2c2e36,
      roughness: 0.88,
      metalness: 0.02,
    }),
    pillowAccent: new THREE.MeshStandardMaterial({
      color: 0x3c414f,
      roughness: 0.82,
      metalness: 0.02,
    }),
    brassMetal: new THREE.MeshStandardMaterial({
      color: 0xb89452,
      roughness: 0.26,
      metalness: 0.82,
    }),
    darkSteel: new THREE.MeshStandardMaterial({
      color: 0x22262e,
      roughness: 0.35,
      metalness: 0.72,
    }),
    stoneCounter: new THREE.MeshStandardMaterial({
      color: 0x3b3835,
      roughness: 0.28,
      metalness: 0.14,
    }),
    bedQuilt: new THREE.MeshStandardMaterial({
      color: 0x455063,
      roughness: 0.86,
      metalness: 0.02,
    }),
    mattressLinen: new THREE.MeshStandardMaterial({
      color: 0xc9ced8,
      roughness: 0.8,
      metalness: 0.01,
    }),
    ceramicWhite: new THREE.MeshStandardMaterial({
      color: 0xe6e8ed,
      roughness: 0.18,
      metalness: 0.08,
    }),
    foliageGreen: new THREE.MeshStandardMaterial({
      color: 0x233829,
      roughness: 0.74,
      metalness: 0.02,
    }),
    contactShadowMat: new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      opacity: 0.52,
      depthWrite: false,
    }),
  };
}

function addContactShadow(
  parent: THREE.Group,
  mat: THREE.MeshBasicMaterial,
  w: number,
  d: number,
  y = 0.016,
): void {
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(w, d), mat);
  shadow.rotation.x = -Math.PI / 2;
  shadow.position.y = y;
  parent.add(shadow);
}

/**
 * Multi-part plush suburban 3-seat sofa (11 parts) grounded at y=0.
 */
export function buildPlushSofaGroup(mats: SharedFurnitureMaterials): THREE.Group {
  const g = new THREE.Group();
  addContactShadow(g, mats.contactShadowMat, 2.5, 1.25);

  const base = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.24, 0.94), mats.plushSofa);
  base.position.set(0, 0.16, 0);
  base.castShadow = true;
  base.receiveShadow = true;
  g.add(base);

  const footGeo = new THREE.CylinderGeometry(0.035, 0.025, 0.06, 8);
  for (const fx of [-0.98, 0.98]) {
    for (const fz of [-0.38, 0.38]) {
      const foot = new THREE.Mesh(footGeo, mats.darkWood);
      foot.position.set(fx, 0.03, fz);
      g.add(foot);
    }
  }

  const backFrame = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.68, 0.22), mats.plushSofa);
  backFrame.position.set(0, 0.56, -0.36);
  backFrame.castShadow = true;
  g.add(backFrame);

  const seatGeo = new THREE.BoxGeometry(0.64, 0.18, 0.72);
  const backCushionGeo = new THREE.BoxGeometry(0.63, 0.42, 0.2);
  for (let i = -1; i <= 1; i++) {
    const seat = new THREE.Mesh(seatGeo, mats.plushSofa);
    seat.position.set(i * 0.66, 0.36, 0.06);
    seat.castShadow = true;
    seat.receiveShadow = true;
    g.add(seat);

    const backC = new THREE.Mesh(backCushionGeo, mats.pillowAccent);
    backC.position.set(i * 0.66, 0.64, -0.22);
    backC.rotation.x = 0.1;
    backC.castShadow = true;
    g.add(backC);
  }

  const armBoxGeo = new THREE.BoxGeometry(0.2, 0.4, 0.92);
  const armRollGeo = new THREE.CylinderGeometry(0.12, 0.12, 0.92, 12);
  armRollGeo.rotateX(Math.PI / 2);

  for (const side of [-1, 1]) {
    const arm = new THREE.Mesh(armBoxGeo, mats.plushSofa);
    arm.position.set(side * 1.04, 0.38, 0);
    arm.castShadow = true;
    g.add(arm);

    const roll = new THREE.Mesh(armRollGeo, mats.plushSofa);
    roll.position.set(side * 1.06, 0.58, 0);
    roll.castShadow = true;
    g.add(roll);
  }

  const throwPillow = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.36, 0.12), mats.pillowAccent);
  throwPillow.position.set(0.76, 0.6, -0.05);
  throwPillow.rotation.set(0.22, -0.45, 0.25);
  throwPillow.castShadow = true;
  g.add(throwPillow);

  return batchGroupMeshes(g);
}

/**
 * Coffee table with lower shelf, school notebook, and water glass (Image 2).
 */
export function buildCoffeeTableGroup(
  mats: SharedFurnitureMaterials,
  isSoftwareGl: boolean,
): THREE.Group {
  const g = new THREE.Group();
  addContactShadow(g, mats.contactShadowMat, 1.35, 0.9);

  const top = new THREE.Mesh(new THREE.BoxGeometry(1.12, 0.06, 0.68), mats.darkWood);
  top.position.y = 0.45;
  top.castShadow = true;
  top.receiveShadow = true;
  g.add(top);

  const shelf = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.03, 0.56), mats.darkWood);
  shelf.position.y = 0.14;
  shelf.receiveShadow = true;
  g.add(shelf);

  const legGeo = new THREE.BoxGeometry(0.06, 0.44, 0.06);
  for (const lx of [-0.5, 0.5]) {
    for (const lz of [-0.28, 0.28]) {
      const leg = new THREE.Mesh(legGeo, mats.darkWood);
      leg.position.set(lx, 0.22, lz);
      leg.castShadow = true;
      g.add(leg);
    }
  }

  const book = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.028, 0.21), mats.mattressLinen);
  book.position.set(-0.14, 0.495, 0.06);
  book.rotation.y = 0.24;
  g.add(book);

  void isSoftwareGl;
  const glassMat = new THREE.MeshStandardMaterial({
    color: 0xdbeafe,
    roughness: 0.06,
    metalness: 0.14,
    transparent: true,
    opacity: 0.34,
    depthWrite: false,
  });
  const tumbler = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.036, 0.11, 14), glassMat);
  tumbler.position.set(0.26, 0.535, 0.12);
  g.add(tumbler);

  return batchGroupMeshes(g);
}

/**
 * Interactive floor-standing end-table + lamp (for Living Room beside sofa).
 */
export function buildInteractiveTableLamp(
  id: string,
  label: string,
  roomName: string,
  mats: SharedFurnitureMaterials,
): InteractiveLampRig {
  const group = new THREE.Group();

  addContactShadow(group, mats.contactShadowMat, 0.75, 0.75);
  const tableTop = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 0.04, 18), mats.darkWood);
  tableTop.position.y = 0.58;
  tableTop.castShadow = true;
  group.add(tableTop);

  const pedestal = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.07, 0.52, 12), mats.darkWood);
  pedestal.position.y = 0.31;
  group.add(pedestal);

  const tableFoot = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.24, 0.05, 16), mats.darkWood);
  tableFoot.position.y = 0.025;
  group.add(tableFoot);

  const lamp = buildTabletopLamp(id, label, roomName, mats);
  lamp.group.position.y = 0.6;
  group.add(lamp.group);

  batchGroupMeshes(group, new Set([lamp.group]));

  return {
    ...lamp,
    group,
  };
}

/**
 * Pure tabletop lamp (NO end-table underneath!) pivoted cleanly at y = 0 so it sits flush
 * directly on top of dressers, nightstands, and writing desks without floating furniture!
 */
export function buildTabletopLamp(
  id: string,
  label: string,
  roomName: string,
  mats: SharedFurnitureMaterials,
): InteractiveLampRig {
  const group = new THREE.Group();

  const footRing = new THREE.Mesh(new THREE.CylinderGeometry(0.088, 0.095, 0.022, 16), mats.brassMetal);
  footRing.position.y = 0.011;
  group.add(footRing);

  const lampBody = new THREE.Mesh(
    new THREE.CylinderGeometry(0.046, 0.084, 0.21, 16),
    mats.cherryWood,
  );
  lampBody.position.y = 0.125;
  lampBody.castShadow = true;
  group.add(lampBody);

  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.013, 0.013, 0.14, 10), mats.brassMetal);
  neck.position.y = 0.285;
  group.add(neck);

  const shadeMat = new THREE.MeshStandardMaterial({
    color: 0x7e776c,
    roughness: 0.78,
    metalness: 0.02,
    emissive: new THREE.Color(0x000000),
    emissiveIntensity: 0,
    side: THREE.DoubleSide,
  });
  const shade = new THREE.Mesh(
    new THREE.CylinderGeometry(0.095, 0.195, 0.22, 18, 1, true),
    shadeMat,
  );
  shade.position.y = 0.405;
  group.add(shade);

  const bulbMat = new THREE.MeshStandardMaterial({
    color: 0xfff3d6,
    roughness: 0.3,
    emissive: new THREE.Color(0x000000),
    emissiveIntensity: 0,
  });
  const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.034, 10, 10), bulbMat);
  bulb.position.y = 0.37;
  group.add(bulb);

  const pointLight = new THREE.PointLight(0xffa94d, 0, 6.5, 1.8);
  pointLight.position.set(0, 0.38, 0);
  pointLight.visible = true;
  group.add(pointLight);

  const hitProxy = new THREE.Mesh(
    new THREE.BoxGeometry(0.46, 0.58, 0.46),
    new THREE.MeshBasicMaterial({ visible: false }),
  );
  hitProxy.position.y = 0.29;
  hitProxy.userData = { interactLampId: id, label };
  group.add(hitProxy);

  batchGroupMeshes(group, new Set([hitProxy, pointLight]));

  return {
    id,
    label,
    roomName,
    group,
    hitProxy,
    pointLight,
    emissiveMaterials: [shadeMat, bulbMat],
    isOn: false,
  };
}

/**
 * Dining room table + 6 spindle-back chairs + centerpiece bowl (Image 6).
 */
export function buildDiningSetGroup(mats: SharedFurnitureMaterials): THREE.Group {
  const g = new THREE.Group();
  addContactShadow(g, mats.contactShadowMat, 2.3, 1.75);

  const tableTop = new THREE.Mesh(new THREE.BoxGeometry(1.85, 0.06, 1.08), mats.darkWood);
  tableTop.position.y = 0.76;
  tableTop.castShadow = true;
  tableTop.receiveShadow = true;
  g.add(tableTop);

  const apron = new THREE.Mesh(new THREE.BoxGeometry(1.68, 0.08, 0.92), mats.darkWood);
  apron.position.y = 0.7;
  g.add(apron);

  const tLegGeo = new THREE.CylinderGeometry(0.04, 0.028, 0.74, 10);
  for (const lx of [-0.8, 0.8]) {
    for (const lz of [-0.42, 0.42]) {
      const leg = new THREE.Mesh(tLegGeo, mats.darkWood);
      leg.position.set(lx, 0.37, lz);
      leg.castShadow = true;
      g.add(leg);
    }
  }

  const bowl = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.1, 0.09, 14), mats.ceramicWhite);
  bowl.position.y = 0.835;
  g.add(bowl);
  const foliage = new THREE.Mesh(new THREE.DodecahedronGeometry(0.15, 1), mats.foliageGreen);
  foliage.scale.set(1.2, 0.65, 1.2);
  foliage.position.y = 0.92;
  g.add(foliage);

  const buildSpindleChair = (): THREE.Group => {
    const cg = new THREE.Group();
    const seat = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.045, 0.44), mats.darkWood);
    seat.position.y = 0.46;
    seat.castShadow = true;
    cg.add(seat);

    const cushion = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.03, 0.4), mats.mattressLinen);
    cushion.position.y = 0.49;
    cg.add(cushion);

    const cLegGeo = new THREE.CylinderGeometry(0.02, 0.015, 0.46, 8);
    for (const cx of [-0.18, 0.18]) {
      for (const cz of [-0.18, 0.18]) {
        const cl = new THREE.Mesh(cLegGeo, mats.darkWood);
        cl.position.set(cx, 0.23, cz);
        cg.add(cl);
      }
    }

    const postGeo = new THREE.CylinderGeometry(0.018, 0.02, 0.52, 8);
    for (const px of [-0.19, 0.19]) {
      const post = new THREE.Mesh(postGeo, mats.darkWood);
      post.position.set(px, 0.72, -0.19);
      cg.add(post);
    }
    const crest = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.055, 0.03), mats.darkWood);
    crest.position.set(0, 0.96, -0.19);
    cg.add(crest);

    const spindleGeo = new THREE.CylinderGeometry(0.008, 0.008, 0.46, 6);
    for (let s = -2; s <= 2; s++) {
      const sp = new THREE.Mesh(spindleGeo, mats.darkWood);
      sp.position.set(s * 0.068, 0.71, -0.19);
      cg.add(sp);
    }
    return cg;
  };

  const placements: Array<{ x: number; z: number; rotY: number }> = [
    { x: -0.45, z: -0.68, rotY: 0 },
    { x: 0.45, z: -0.68, rotY: 0 },
    { x: -0.45, z: 0.68, rotY: Math.PI },
    { x: 0.45, z: 0.68, rotY: Math.PI },
    { x: -1.08, z: 0, rotY: Math.PI / 2 },
    { x: 1.08, z: 0, rotY: -Math.PI / 2 },
  ];
  for (const p of placements) {
    const ch = buildSpindleChair();
    ch.position.set(p.x, 0, p.z);
    ch.rotation.y = p.rotY;
    g.add(ch);
  }

  return batchGroupMeshes(g);
}

/**
 * 5-arm wrought-iron chandelier hanging over the dining table (Image 6).
 */
export function buildChandelierLamp(
  id: string,
  label: string,
  roomName: string,
  mats: SharedFurnitureMaterials,
): InteractiveLampRig {
  const group = new THREE.Group();

  const canopy = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.04, 14), mats.darkSteel);
  canopy.position.y = 2.98;
  group.add(canopy);

  const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.88, 8), mats.darkSteel);
  rod.position.y = 2.54;
  group.add(rod);

  const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.04, 0.1, 12), mats.darkSteel);
  hub.position.y = 2.08;
  group.add(hub);

  const cupMat = new THREE.MeshStandardMaterial({
    color: 0xe6e2d8,
    roughness: 0.55,
    emissive: new THREE.Color(0x000000),
    emissiveIntensity: 0,
    side: THREE.DoubleSide,
  });

  for (let i = 0; i < 5; i++) {
    const ang = (i / 5) * Math.PI * 2;
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.018, 0.018), mats.darkSteel);
    arm.position.set(Math.cos(ang) * 0.16, 2.06, Math.sin(ang) * 0.16);
    arm.rotation.y = -ang;
    group.add(arm);

    const cup = new THREE.Mesh(
      new THREE.CylinderGeometry(0.085, 0.035, 0.11, 12, 1, true),
      cupMat,
    );
    cup.position.set(Math.cos(ang) * 0.31, 2.01, Math.sin(ang) * 0.31);
    group.add(cup);
  }

  const pointLight = new THREE.PointLight(0xffb05c, 0, 8.0, 1.8);
  pointLight.position.set(0, 1.95, 0);
  pointLight.visible = true;
  group.add(pointLight);

  const hitProxy = new THREE.Mesh(
    new THREE.BoxGeometry(0.85, 0.6, 0.85),
    new THREE.MeshBasicMaterial({ visible: false }),
  );
  hitProxy.position.y = 2.15;
  hitProxy.userData = { interactLampId: id, label };
  group.add(hitProxy);

  batchGroupMeshes(group, new Set([hitProxy, pointLight]));

  return {
    id,
    label,
    roomName,
    group,
    hitProxy,
    pointLight,
    emissiveMaterials: [cupMat],
    isOn: false,
  };
}

/**
 * Sideboard buffet cabinet + framed glossy picture on Dining wall (Image 6).
 */
export function buildSideboardGroup(mats: SharedFurnitureMaterials): THREE.Group {
  const g = new THREE.Group();
  addContactShadow(g, mats.contactShadowMat, 0.72, 1.65);

  const body = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.86, 1.48), mats.darkWood);
  body.position.y = 0.45;
  body.castShadow = true;
  body.receiveShadow = true;
  g.add(body);

  const top = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.04, 1.54), mats.cherryWood);
  top.position.y = 0.89;
  g.add(top);

  for (let i = -1; i <= 1; i++) {
    const door = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.56, 0.42), mats.cherryWood);
    door.position.set(0.27, 0.38, i * 0.46);
    g.add(door);

    const knob = new THREE.Mesh(new THREE.SphereGeometry(0.016, 8, 8), mats.brassMetal);
    knob.position.set(0.29, 0.44, i * 0.46 + 0.14);
    g.add(knob);
  }

  const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.07, 0.14, 12), mats.ceramicWhite);
  pot.position.set(0, 0.98, -0.45);
  g.add(pot);
  const leaves = new THREE.Mesh(new THREE.DodecahedronGeometry(0.16, 1), mats.foliageGreen);
  leaves.position.set(0, 1.12, -0.45);
  g.add(leaves);

  const frame = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.78, 0.96), mats.darkWood);
  frame.position.set(-0.24, 1.68, 0);
  g.add(frame);

  const glassArt = new THREE.Mesh(
    new THREE.BoxGeometry(0.02, 0.66, 0.84),
    new THREE.MeshStandardMaterial({
      color: 0x1e2c45,
      roughness: 0.08,
      metalness: 0.65,
    }),
  );
  glassArt.position.set(-0.22, 1.68, 0);
  g.add(glassArt);

  return batchGroupMeshes(g);
}

/**
 * Kitchen island counter with stone overhang + cereal bowl (Image 4).
 */
export function buildKitchenIslandGroup(mats: SharedFurnitureMaterials): THREE.Group {
  const g = new THREE.Group();
  addContactShadow(g, mats.contactShadowMat, 1.55, 1.35);

  const base = new THREE.Mesh(new THREE.BoxGeometry(1.22, 0.88, 1.05), mats.cherryWood);
  base.position.y = 0.44;
  base.castShadow = true;
  base.receiveShadow = true;
  g.add(base);

  const counter = new THREE.Mesh(new THREE.BoxGeometry(1.36, 0.05, 1.22), mats.stoneCounter);
  counter.position.y = 0.905;
  counter.castShadow = true;
  counter.receiveShadow = true;
  g.add(counter);

  const bowl = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.06, 0.075, 14), mats.ceramicWhite);
  bowl.position.set(-0.36, 0.968, -0.28);
  g.add(bowl);

  const napkin = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.008, 0.18), mats.mattressLinen);
  napkin.position.set(-0.1, 0.935, -0.24);
  napkin.rotation.y = 0.3;
  g.add(napkin);

  return batchGroupMeshes(g);
}

/**
 * Overhauled Bedroom Suite (Kamar Tidur — Image 3):
 * 1. Grounded cherry bed flush against West wall (x = -7.92) with clean fitted sheet, pillows,
 *    and seamlessly draped comforter skirt with rounded edge bolsters (zero floating tilted boxes!).
 * 2. Bedside cherry nightstand against West wall with digital wake-up clock.
 * 3. Tall 5-drawer cherry dresser flush against the NW closet wall (x = -6.65), facing East (+X)
 *    with brass pulls and framed wall mirror (matches both Image 3 & Hallway sightline Image 5!).
 * 4. Multi-part East-wall dresser cabinet + hollow rimmed wastebasket grounded with contact shadow.
 */
export function buildBedroomFurnitureGroup(mats: SharedFurnitureMaterials): THREE.Group {
  const g = new THREE.Group();

  // 1. Queen Bed flush against West wall (headboard at x = -7.86, bed center at x = -6.78, z = -6.06)
  // Leaves 0.71m clearance to South wall and 1.41m clearance to NW alcove wall!
  const bed = new THREE.Group();
  bed.position.set(-6.78, 0, -6.06);
  addContactShadow(bed, mats.contactShadowMat, 2.42, 1.94);

  // 4 grounded corner cherry legs (y = 0 .. 0.16)
  const legGeo = new THREE.CylinderGeometry(0.042, 0.032, 0.16, 10);
  for (const lx of [-1.02, 1.02]) {
    for (const lz of [-0.74, 0.74]) {
      const leg = new THREE.Mesh(legGeo, mats.cherryWood);
      leg.position.set(lx, 0.08, lz);
      bed.add(leg);
    }
  }

  // Headboard with raised top molding rail
  const headboard = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1.22, 1.68), mats.cherryWood);
  headboard.position.set(-1.08, 0.62, 0);
  headboard.castShadow = true;
  bed.add(headboard);

  const headCap = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.06, 1.74), mats.cherryWood);
  headCap.position.set(-1.08, 1.24, 0);
  bed.add(headCap);

  // Wooden frame rails (y = 0.14 .. 0.30)
  const bedFrame = new THREE.Mesh(new THREE.BoxGeometry(2.12, 0.16, 1.6), mats.cherryWood);
  bedFrame.position.set(0, 0.22, 0);
  bedFrame.castShadow = true;
  bedFrame.receiveShadow = true;
  bed.add(bedFrame);

  // Fitted linen mattress strictly inside y = [0.30, 0.50], z = [-0.75, +0.75] (zero overlap with quilt!)
  const mattress = new THREE.Mesh(new THREE.BoxGeometry(2.04, 0.2, 1.5), mats.mattressLinen);
  mattress.position.set(0.01, 0.4, 0);
  mattress.receiveShadow = true;
  bed.add(mattress);

  // Single Manifold Sculpted 3D Draped Comforter (ExtrudeGeometry U-arch wrapping cleanly outside mattress)
  // Eliminates all coplanar Z-fighting & jagged intersections!
  const outerZ = 0.825;
  const innerZ = 0.775;
  const topOuterY = 0.562;
  const topInnerY = 0.516;
  const skirtBotY = 0.13;

  const quiltShape = new THREE.Shape();
  quiltShape.moveTo(-outerZ, skirtBotY);
  quiltShape.lineTo(-outerZ, topOuterY - 0.06);
  quiltShape.quadraticCurveTo(-outerZ, topOuterY, -outerZ + 0.065, topOuterY);
  quiltShape.lineTo(outerZ - 0.065, topOuterY);
  quiltShape.quadraticCurveTo(outerZ, topOuterY, outerZ, topOuterY - 0.06);
  quiltShape.lineTo(outerZ, skirtBotY);
  quiltShape.lineTo(innerZ, skirtBotY);
  quiltShape.lineTo(innerZ, topInnerY);
  quiltShape.lineTo(-innerZ, topInnerY);
  quiltShape.lineTo(-innerZ, skirtBotY);
  quiltShape.closePath();

  const quiltLenX = 1.44; // spans x in [-0.38, +1.06]
  const quiltGeo = new THREE.ExtrudeGeometry(quiltShape, {
    depth: quiltLenX,
    bevelEnabled: true,
    bevelSegments: 3,
    steps: 1,
    bevelSize: 0.016,
    bevelThickness: 0.016,
  });
  quiltGeo.rotateY(Math.PI / 2);
  quiltGeo.translate(-0.38, 0, 0);

  const comforter = new THREE.Mesh(quiltGeo, mats.bedQuilt);
  comforter.castShadow = true;
  comforter.receiveShadow = true;
  bed.add(comforter);

  // Foot-end overhanging drape panel (inset 0.02m inside outerZ and offset +0.022m past mattress foot so zero coplanar faces)
  const footDrape = new THREE.Mesh(
    new THREE.BoxGeometry(0.052, topOuterY - skirtBotY - 0.02, (innerZ - 0.01) * 2),
    mats.bedQuilt,
  );
  footDrape.position.set(1.068, (topOuterY + skirtBotY) * 0.5 - 0.01, 0);
  footDrape.castShadow = true;
  footDrape.receiveShadow = true;
  bed.add(footDrape);

  // Subtle raised quilted baffle channels strictly above topOuterY (y = 0.576)
  for (const qx of [-0.04, 0.34, 0.72]) {
    const rib = new THREE.Mesh(
      new THREE.BoxGeometry(0.24, 0.014, (outerZ - 0.07) * 2),
      mats.bedQuilt,
    );
    rib.position.set(qx, topOuterY + 0.008, 0);
    bed.add(rib);
  }

  // Folded-back crisp white top-sheet cuff strictly ABOVE the comforter top (y = 0.584 -> zero Z-fighting!)
  const collarShape = new THREE.Shape();
  const colOuterZ = 0.838;
  const colInnerZ = 0.805;
  collarShape.moveTo(-colOuterZ, 0.34);
  collarShape.lineTo(-colOuterZ, 0.555);
  collarShape.quadraticCurveTo(-colOuterZ, 0.594, -colOuterZ + 0.05, 0.594);
  collarShape.lineTo(colOuterZ - 0.05, 0.594);
  collarShape.quadraticCurveTo(colOuterZ, 0.594, colOuterZ, 0.555);
  collarShape.lineTo(colOuterZ, 0.34);
  collarShape.lineTo(colInnerZ, 0.34);
  collarShape.lineTo(colInnerZ, 0.566);
  collarShape.lineTo(-colInnerZ, 0.566);
  collarShape.lineTo(-colInnerZ, 0.34);
  collarShape.closePath();

  const collarGeo = new THREE.ExtrudeGeometry(collarShape, {
    depth: 0.24,
    bevelEnabled: true,
    bevelSegments: 2,
    steps: 1,
    bevelSize: 0.01,
    bevelThickness: 0.01,
  });
  collarGeo.rotateY(Math.PI / 2);
  collarGeo.translate(-0.5, 0, 0);
  const sheetCollar = new THREE.Mesh(collarGeo, mats.mattressLinen);
  sheetCollar.castShadow = true;
  bed.add(sheetCollar);

  // 2 plush sleeping pillows + 1 accent cushion cleanly forward of the collar
  for (const pz of [-0.39, 0.39]) {
    const pillow = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.13, 0.62), mats.mattressLinen);
    pillow.position.set(-0.79, 0.585, pz);
    pillow.rotation.z = -0.14;
    pillow.castShadow = true;
    bed.add(pillow);
  }
  const throwCushion = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.22, 0.42), mats.pillowAccent);
  throwCushion.position.set(-0.61, 0.65, 0);
  throwCushion.rotation.z = -0.24;
  bed.add(throwCushion);

  g.add(bed);

  // 2. Bedside Nightstand (Lemari Kecil) beside North side of bed with generous clear wall around it!
  // Bed North edge is at z = -6.89; nightstand sits at z = -7.42 (0.29m clear from bed, 0.66m clear from z=-8.32 alcove wall!)
  const nightstand = new THREE.Group();
  nightstand.position.set(-7.68, 0, -7.42);
  addContactShadow(nightstand, mats.contactShadowMat, 0.56, 0.56);

  const nsBody = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.52, 0.46), mats.cherryWood);
  nsBody.position.y = 0.3;
  nsBody.castShadow = true;
  nightstand.add(nsBody);

  const nsTop = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.035, 0.5), mats.cherryWood);
  nsTop.position.y = 0.575;
  nightstand.add(nsTop);

  for (const lx of [-0.17, 0.17]) {
    for (const lz of [-0.19, 0.19]) {
      const nl = new THREE.Mesh(
        new THREE.CylinderGeometry(0.02, 0.015, 0.08, 8),
        mats.cherryWood,
      );
      nl.position.set(lx, 0.04, lz);
      nightstand.add(nl);
    }
  }
  const nsKnob = new THREE.Mesh(new THREE.SphereGeometry(0.014, 8, 8), mats.brassMetal);
  nsKnob.position.set(0.22, 0.42, 0);
  nightstand.add(nsKnob);

  const alarmBody = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.06, 0.14), mats.darkSteel);
  alarmBody.position.set(0.04, 0.622, 0.04);
  alarmBody.rotation.y = -0.22;
  nightstand.add(alarmBody);
  g.add(nightstand);

  // 3. Tall 5-Drawer Cherry Dresser flush against NW alcove wall (x = -6.65, z = -9.05), facing East (+X)!
  const dresser = new THREE.Group();
  dresser.position.set(-6.34, 0, -9.05);
  dresser.rotation.y = Math.PI / 2;
  addContactShadow(dresser, mats.contactShadowMat, 1.2, 0.72);

  const dPlinth = new THREE.Mesh(new THREE.BoxGeometry(1.04, 0.09, 0.56), mats.darkWood);
  dPlinth.position.y = 0.045;
  dresser.add(dPlinth);

  const dBody = new THREE.Mesh(new THREE.BoxGeometry(1.0, 1.24, 0.54), mats.cherryWood);
  dBody.position.y = 0.71;
  dBody.castShadow = true;
  dBody.receiveShadow = true;
  dresser.add(dBody);

  const dTop = new THREE.Mesh(new THREE.BoxGeometry(1.08, 0.04, 0.6), mats.cherryWood);
  dTop.position.y = 1.34;
  dTop.castShadow = true;
  dTop.receiveShadow = true;
  dresser.add(dTop);

  for (let row = 0; row < 5; row++) {
    const dy = 0.22 + row * 0.24;
    const drawerFace = new THREE.Mesh(new THREE.BoxGeometry(0.88, 0.19, 0.028), mats.cherryWood);
    drawerFace.position.set(0, dy, 0.28);
    dresser.add(drawerFace);

    for (const kx of [-0.26, 0.26]) {
      const pull = new THREE.Mesh(new THREE.SphereGeometry(0.017, 8, 8), mats.brassMetal);
      pull.position.set(kx, dy, 0.305);
      dresser.add(pull);
    }
  }
  g.add(dresser);

  // Framed wall mirror mounted on NW alcove wall above dresser
  const mirrorGroup = new THREE.Group();
  mirrorGroup.position.set(-6.56, 1.88, -9.05);
  const mFrame = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.74, 0.6), mats.darkWood);
  const mGlass = new THREE.Mesh(
    new THREE.BoxGeometry(0.02, 0.62, 0.48),
    new THREE.MeshStandardMaterial({
      color: 0x243a5e,
      roughness: 0.06,
      metalness: 0.78,
    }),
  );
  mGlass.position.x = 0.015;
  mirrorGroup.add(mFrame, mGlass);
  g.add(mirrorGroup);

  // 4. Multi-part East-Wall Dresser Cabinet shifted North (z = -8.22) so the East-wall Bathroom Door has >= 1.6m clear space!
  const eastCabinet = new THREE.Group();
  eastCabinet.position.set(-2.74, 0, -8.22);
  addContactShadow(eastCabinet, mats.contactShadowMat, 0.68, 1.24);

  const ecPlinth = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.08, 1.08), mats.darkWood);
  ecPlinth.position.y = 0.04;
  eastCabinet.add(ecPlinth);

  const ecBody = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.78, 1.06), mats.darkWood);
  ecBody.position.y = 0.47;
  ecBody.castShadow = true;
  ecBody.receiveShadow = true;
  eastCabinet.add(ecBody);

  const ecTop = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.04, 1.14), mats.cherryWood);
  ecTop.position.y = 0.88;
  ecTop.castShadow = true;
  eastCabinet.add(ecTop);

  for (let row = 0; row < 3; row++) {
    const dy = 0.22 + row * 0.24;
    const face = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.19, 0.94), mats.cherryWood);
    face.position.set(-0.24, dy, 0);
    eastCabinet.add(face);
    for (const kz of [-0.26, 0.26]) {
      const knob = new THREE.Mesh(new THREE.SphereGeometry(0.015, 8, 8), mats.brassMetal);
      knob.position.set(-0.26, dy, kz);
      eastCabinet.add(knob);
    }
  }

  const book1 = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.035, 0.32), mats.bedQuilt);
  book1.position.set(0, 0.918, -0.22);
  book1.rotation.y = 0.12;
  eastCabinet.add(book1);
  const book2 = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.03, 0.28), mats.mattressLinen);
  book2.position.set(0.01, 0.95, -0.21);
  book2.rotation.y = -0.08;
  eastCabinet.add(book2);
  g.add(eastCabinet);

  // 5. Grounded Rimmed Cylindrical Wastebasket neatly beside East Cabinet (z = -7.24, > 1.25m clear of Bathroom Door!)
  const binGroup = new THREE.Group();
  binGroup.position.set(-2.84, 0, -7.24);
  addContactShadow(binGroup, mats.contactShadowMat, 0.46, 0.46);

  const binOuter = new THREE.Mesh(
    new THREE.CylinderGeometry(0.165, 0.13, 0.35, 18, 1, true),
    new THREE.MeshStandardMaterial({
      color: 0x1d222b,
      roughness: 0.48,
      metalness: 0.32,
      side: THREE.DoubleSide,
    }),
  );
  binOuter.position.y = 0.175;
  binOuter.castShadow = true;
  binGroup.add(binOuter);

  const binBottom = new THREE.Mesh(new THREE.CircleGeometry(0.13, 16), mats.darkSteel);
  binBottom.rotation.x = -Math.PI / 2;
  binBottom.position.y = 0.01;
  binGroup.add(binBottom);

  const binRim = new THREE.Mesh(new THREE.TorusGeometry(0.165, 0.012, 8, 20), mats.darkSteel);
  binRim.rotation.x = Math.PI / 2;
  binRim.position.y = 0.35;
  binGroup.add(binRim);

  const crumpledPaper = new THREE.Mesh(
    new THREE.DodecahedronGeometry(0.055, 0),
    mats.mattressLinen,
  );
  crumpledPaper.position.set(0.03, 0.08, -0.02);
  binGroup.add(crumpledPaper);
  g.add(binGroup);

  // 6. Dedicated En-Suite Bathroom Door (Pintu Kamar Mandi Dalam) cleanly spaced on East Wall (x = -2.47, z = -5.48)
  // 1.72m away from the bedroom entry door, 3.25m across from the bed/nightstand, and 1.25m away from East furniture!
  const bathDoor = new THREE.Group();
  bathDoor.position.set(-2.485, 0, -5.48);

  // Marble/stone bathroom threshold strip
  const threshold = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.022, 0.94), mats.stoneCounter);
  threshold.position.set(-0.02, 0.011, 0);
  bathDoor.add(threshold);

  // Side jamb casings + header lintel trim
  for (const sz of [-0.46, 0.46]) {
    const jamb = new THREE.Mesh(new THREE.BoxGeometry(0.06, 2.16, 0.075), mats.whiteTrim);
    jamb.position.set(0, 1.08, sz);
    bathDoor.add(jamb);
  }
  const headerTrim = new THREE.Mesh(new THREE.BoxGeometry(0.065, 0.085, 1.02), mats.whiteTrim);
  headerTrim.position.set(0, 2.18, 0);
  bathDoor.add(headerTrim);

  // Recessed white paneled bathroom door leaf
  const doorLeaf = new THREE.Mesh(new THREE.BoxGeometry(0.042, 2.12, 0.84), mats.whiteTrim);
  doorLeaf.position.set(0.008, 1.06, 0);
  bathDoor.add(doorLeaf);

  // Frosted privacy glass upper insert + lower shaker panel molding
  const frostedPane = new THREE.Mesh(
    new THREE.BoxGeometry(0.05, 0.62, 0.56),
    new THREE.MeshStandardMaterial({
      color: 0xc9d9f0,
      roughness: 0.35,
      metalness: 0.1,
    }),
  );
  frostedPane.position.set(-0.012, 1.54, 0);
  bathDoor.add(frostedPane);

  const lowerPanel = new THREE.Mesh(
    new THREE.BoxGeometry(0.05, 0.72, 0.58),
    new THREE.MeshStandardMaterial({
      color: 0xcfd4de,
      roughness: 0.65,
      metalness: 0.02,
    }),
  );
  lowerPanel.position.set(-0.012, 0.62, 0);
  bathDoor.add(lowerPanel);

  // Brushed brass bathroom lever handle + rosette
  const rosette = new THREE.Mesh(
    new THREE.CylinderGeometry(0.028, 0.028, 0.014, 12),
    mats.brassMetal,
  );
  rosette.rotation.z = Math.PI / 2;
  rosette.position.set(-0.02, 0.98, 0.33);
  bathDoor.add(rosette);

  const lever = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.018, 0.11), mats.brassMetal);
  lever.position.set(-0.042, 0.98, 0.29);
  bathDoor.add(lever);

  g.add(bathDoor);

  return batchGroupMeshes(g);
}

/**
 * Hallway louvered bi-fold closet doors, thermostat, wall frames & ceiling attic hatch (Image 5).
 */
export function buildHallwayDetailsGroup(mats: SharedFurnitureMaterials): THREE.Group {
  const g = new THREE.Group();

  const closet = new THREE.Group();
  closet.position.set(-5.9, 0, -0.2);

  for (const dz of [-0.46, 0.46]) {
    const panel = new THREE.Mesh(new THREE.BoxGeometry(0.04, 2.12, 0.88), mats.whiteTrim);
    panel.position.set(0, 1.06, dz);
    closet.add(panel);

    for (let sy = 0.25; sy <= 1.92; sy += 0.09) {
      if (Math.abs(sy - 1.06) < 0.08) continue;
      const slat = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.035, 0.72), mats.whiteTrim);
      slat.position.set(0.025, sy, dz);
      slat.rotation.z = 0.25;
      closet.add(slat);
    }

    const knob = new THREE.Mesh(new THREE.SphereGeometry(0.018, 8, 8), mats.brassMetal);
    knob.position.set(0.04, 1.02, dz * 0.35);
    closet.add(knob);
  }
  g.add(closet);

  const thermo = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.12, 0.16), mats.whiteTrim);
  thermo.position.set(-5.9, 1.48, -1.75);
  g.add(thermo);

  for (const fz of [-2.55, -3.35]) {
    const frame = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.36, 0.28), mats.darkWood);
    frame.position.set(-5.9, 1.56, fz);
    g.add(frame);
  }

  const hatch = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.03, 1.18), mats.whiteTrim);
  hatch.position.set(-4.8, 2.98, -1.8);
  g.add(hatch);

  const pullString = new THREE.Mesh(
    new THREE.CylinderGeometry(0.004, 0.004, 0.34, 6),
    mats.darkSteel,
  );
  pullString.position.set(-4.8, 2.8, -1.5);
  g.add(pullString);

  return batchGroupMeshes(g);
}

/**
 * Full 16-step walkable carpeted staircase ascending from Foyer (y=0, z=6.26) through the open
 * stairwell ceiling up to Lantai 2 (y=3.12, z=2.50), plus wooden balustrade & spindles around
 * the Lantai 2 gallery overlook right next to the stairs!
 */
export function buildFoyerStairsGroup(
  mats: SharedFurnitureMaterials,
  wallMat: THREE.Material,
): THREE.Group {
  const g = new THREE.Group();

  const stairCarpetMat = new THREE.MeshStandardMaterial({
    color: 0x625d56,
    roughness: 0.9,
    metalness: 0.02,
  });

  const numSteps = 16;
  const totalRun = STAIR_BOTTOM_Z - STAIR_TOP_Z; // 3.76m
  const stepD = totalRun / numSteps; // 0.235m
  const stepH = SECOND_FLOOR_Y / numSteps; // 0.195m
  const stairCenterX = 1.54;
  const stairWidth = 1.12;

  for (let s = 0; s < numSteps; s++) {
    const topY = (s + 1) * stepH;
    const zCenter = STAIR_BOTTOM_Z - (s + 0.5) * stepD;

    // Under-step structural riser block + Foyer under-stair spandrel enclosure
    const block = new THREE.Mesh(
      new THREE.BoxGeometry(stairWidth, topY - 0.028, stepD + 0.01),
      wallMat,
    );
    block.position.set(stairCenterX, (topY - 0.028) * 0.5, zCenter);
    block.castShadow = true;
    block.receiveShadow = true;
    g.add(block);

    // Crisp white riser face facing South (+Z)
    const riser = new THREE.Mesh(
      new THREE.BoxGeometry(stairWidth + 0.01, stepH, 0.018),
      mats.whiteTrim,
    );
    riser.position.set(stairCenterX, topY - stepH * 0.5, zCenter + stepD * 0.5);
    g.add(riser);

    // Plush carpeted tread with slight front bullnose overhang
    const tread = new THREE.Mesh(
      new THREE.BoxGeometry(stairWidth + 0.02, 0.032, stepD + 0.035),
      stairCarpetMat,
    );
    tread.position.set(stairCenterX, topY - 0.014, zCenter + 0.01);
    tread.castShadow = true;
    tread.receiveShadow = true;
    g.add(tread);

    // Inner staircase spindles rising to sloped handrail for steps exposed to Foyer (z >= 4.35)
    if (zCenter >= 4.25) {
      const railY = topY + 0.88;
      const spindle = new THREE.Mesh(
        new THREE.BoxGeometry(0.026, 0.88, 0.026),
        mats.whiteTrim,
      );
      spindle.position.set(0.98, topY + 0.44, zCenter);
      g.add(spindle);

      if (s === 0) {
        // Bottom newel post in Foyer
        const botNewel = new THREE.Mesh(
          new THREE.BoxGeometry(0.095, 1.08, 0.095),
          mats.cherryWood,
        );
        botNewel.position.set(0.98, 0.54, zCenter + 0.08);
        botNewel.castShadow = true;
        g.add(botNewel);

        const cap = new THREE.Mesh(new THREE.SphereGeometry(0.052, 10, 10), mats.cherryWood);
        cap.position.set(0.98, 1.11, zCenter + 0.08);
        g.add(cap);
      }
      void railY;
    }
  }

  // Sloped white stringer trim along West edge of stairs
  const slopeAngle = Math.atan2(SECOND_FLOOR_Y, totalRun); // ~0.693 rad
  const slopeLen = Math.hypot(totalRun, SECOND_FLOOR_Y) + 0.25;
  const stringer = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.22, slopeLen), mats.whiteTrim);
  stringer.position.set(0.97, SECOND_FLOOR_Y * 0.5 - 0.04, (STAIR_BOTTOM_Z + STAIR_TOP_Z) * 0.5);
  stringer.rotation.x = slopeAngle;
  g.add(stringer);

  // Sloped cherry wood handrails on BOTH East wall (x = 2.08) and West open side (x = 0.98)
  for (const rx of [0.98, 2.08]) {
    const rail = new THREE.Mesh(
      new THREE.CylinderGeometry(0.028, 0.028, slopeLen, 10),
      mats.cherryWood,
    );
    rail.position.set(rx, SECOND_FLOOR_Y * 0.5 + 0.9, (STAIR_BOTTOM_Z + STAIR_TOP_Z) * 0.5);
    rail.rotation.x = slopeAngle + Math.PI / 2;
    g.add(rail);
  }

  // --- UPSTAIRS WOODEN BALUSTRADE & SPINDLES NEXT TO STAIRS (y = 3.12 .. 4.08) ---
  const railH = 0.94;
  const railTopY = SECOND_FLOOR_Y + railH;

  // Helper to build a balustrade run between (x0, z0) and (x1, z1) at y = SECOND_FLOOR_Y
  const addBalustradeRun = (x0: number, z0: number, x1: number, z1: number) => {
    const dx = x1 - x0;
    const dz = z1 - z0;
    const len = Math.hypot(dx, dz);
    const ang = Math.atan2(dz, dx);
    const cx = (x0 + x1) * 0.5;
    const cz = (z0 + z1) * 0.5;

    const topRail = new THREE.Mesh(new THREE.BoxGeometry(len, 0.055, 0.075), mats.cherryWood);
    topRail.position.set(cx, railTopY, cz);
    topRail.rotation.y = -ang;
    topRail.castShadow = true;
    g.add(topRail);

    const shoeRail = new THREE.Mesh(new THREE.BoxGeometry(len, 0.045, 0.065), mats.whiteTrim);
    shoeRail.position.set(cx, SECOND_FLOOR_Y + 0.04, cz);
    shoeRail.rotation.y = -ang;
    g.add(shoeRail);

    const count = Math.max(2, Math.floor(len / 0.14));
    const spindleGeo = new THREE.BoxGeometry(0.026, railH - 0.08, 0.026);
    for (let i = 1; i < count; i++) {
      const f = i / count;
      const sp = new THREE.Mesh(spindleGeo, mats.whiteTrim);
      sp.position.set(x0 + dx * f, SECOND_FLOOR_Y + railH * 0.5, z0 + dz * f);
      g.add(sp);
    }
  };

  // Run 1: North-South balustrade right next to stairwell (x = 0.94, z: 2.52 -> 4.32)
  addBalustradeRun(0.94, 2.52, 0.94, 4.32);
  // Run 2: East-West gallery balustrade overlooking Foyer atrium (z = 4.32, x: -2.16 -> 0.94)
  addBalustradeRun(-2.16, 4.32, 0.94, 4.32);

  // Turned cherry corner newel posts on Lantai 2
  for (const [nx, nz] of [
    [0.94, 2.52],
    [0.94, 4.32],
    [-2.14, 4.32],
  ]) {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.095, 1.04, 0.095), mats.cherryWood);
    post.position.set(nx, SECOND_FLOOR_Y + 0.52, nz);
    post.castShadow = true;
    g.add(post);

    const finial = new THREE.Mesh(new THREE.SphereGeometry(0.05, 10, 10), mats.cherryWood);
    finial.position.set(nx, SECOND_FLOOR_Y + 1.07, nz);
    g.add(finial);
  }

  // Striped dark foyer entry mat on ground floor (Image 8!)
  const rugMat = new THREE.MeshStandardMaterial({
    color: 0x22262e,
    roughness: 0.92,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const rug = new THREE.Mesh(new THREE.BoxGeometry(1.15, 0.016, 1.55), rugMat);
  rug.position.set(-0.45, 0.018, 4.2);
  rug.receiveShadow = true;
  g.add(rug);

  return batchGroupMeshes(g);
}

/**
 * Second Floor (Lantai 2 · Ruang Atas) furniture suite grounded cleanly at y = SECOND_FLOOR_Y (3.12m):
 * - Tall oak/cherry bookshelf flush against West wall with multi-colored hardcover books
 * - Cozy upholstered reading armchair + side table + ceramic mug in NE corner
 * - Console writing desk + chair against North wall
 * - Woven area rug + framed wall paintings
 */
export function buildSecondFloorFurnitureGroup(mats: SharedFurnitureMaterials): THREE.Group {
  const g = new THREE.Group();
  const y0 = SECOND_FLOOR_Y;

  // 1. Woven area rug in center of Lantai 2 (offset >= 0.02m above y0 so zero Z-fighting)
  const loftRug = new THREE.Mesh(
    new THREE.BoxGeometry(2.7, 0.018, 2.1),
    new THREE.MeshStandardMaterial({
      color: 0x333c4d,
      roughness: 0.92,
      metalness: 0.01,
    }),
  );
  loftRug.position.set(0.85, y0 + 0.02, -1.25);
  loftRug.receiveShadow = true;
  g.add(loftRug);

  // 2. Tall 5-Shelf Bookcase flush against West wall (x = -2.32 inner face -> center at x = -2.06, z = -0.95)
  const bookcase = new THREE.Group();
  bookcase.position.set(-2.06, y0, -0.95);
  addContactShadow(bookcase, mats.contactShadowMat, 0.62, 1.95);

  const bcBack = new THREE.Mesh(new THREE.BoxGeometry(0.03, 1.96, 1.76), mats.darkWood);
  bcBack.position.set(-0.2, 0.98, 0);
  bookcase.add(bcBack);

  for (const sz of [-0.86, 0.86]) {
    const sideWall = new THREE.Mesh(new THREE.BoxGeometry(0.42, 1.98, 0.04), mats.cherryWood);
    sideWall.position.set(0, 0.99, sz);
    sideWall.castShadow = true;
    bookcase.add(sideWall);
  }

  const bookColors = [0x6b2d26, 0x264166, 0x344f3b, 0x70562e, 0x4b3d59, 0xb8ad9b];
  const bookMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.72,
  });
  const bookGeos: THREE.BufferGeometry[] = [];
  const bookBakeMat = new THREE.Matrix4();
  for (let sh = 0; sh < 5; sh++) {
    const sy = 0.08 + sh * 0.44;
    const shelf = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.032, 1.7), mats.cherryWood);
    shelf.position.set(0, sy, 0);
    bookcase.add(shelf);

    if (sh < 4) {
      // Populate shelf with clustered books merged via vertex colors into 1 draw call
      let curZ = -0.74;
      let idx = sh * 5;
      while (curZ < 0.65) {
        const thick = 0.032 + ((idx * 17) % 5) * 0.008;
        const bh = 0.22 + ((idx * 13) % 4) * 0.03;
        const rawGeo = new THREE.BoxGeometry(0.24, bh, thick);
        const normGeo = normalizeForMerge(rawGeo, { keepIndex: true });
        bookBakeMat.makeTranslation(
          0.03,
          sy + 0.016 + bh * 0.5,
          curZ + thick * 0.5,
        );
        normGeo.applyMatrix4(bookBakeMat);
        stampVertexColor(normGeo, bookColors[idx % bookColors.length]);
        bookGeos.push(normGeo);
        curZ += thick + ((idx % 4 === 3) ? 0.14 : 0.006);
        idx++;
      }
    }
  }
  const booksMesh = new THREE.Mesh(mergeAndDispose(bookGeos), bookMat);
  bookcase.add(booksMesh);
  const bcCrown = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.05, 1.84), mats.cherryWood);
  bcCrown.position.set(0.01, 1.99, 0);
  bookcase.add(bcCrown);
  g.add(bookcase);

  // 3. Cozy Reading Armchair + Round Side Table in NE corner (x = 2.85, z = -2.55)
  const chair = new THREE.Group();
  chair.position.set(2.85, y0, -2.55);
  chair.rotation.y = -Math.PI * 0.72; // Faces SW into upstairs loft
  addContactShadow(chair, mats.contactShadowMat, 1.05, 1.05);

  const cBase = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.24, 0.84), mats.plushSofa);
  cBase.position.y = 0.18;
  cBase.castShadow = true;
  chair.add(cBase);

  const cSeat = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.16, 0.66), mats.pillowAccent);
  cSeat.position.set(0, 0.36, 0.05);
  chair.add(cSeat);

  const cBack = new THREE.Mesh(new THREE.BoxGeometry(0.84, 0.64, 0.2), mats.plushSofa);
  cBack.position.set(0, 0.56, -0.32);
  cBack.rotation.x = -0.08;
  cBack.castShadow = true;
  chair.add(cBack);

  for (const side of [-1, 1]) {
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.38, 0.8), mats.plushSofa);
    arm.position.set(side * 0.38, 0.38, 0);
    chair.add(arm);
  }
  for (const lx of [-0.34, 0.34]) {
    for (const lz of [-0.32, 0.32]) {
      const cl = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.02, 0.08, 8), mats.darkWood);
      cl.position.set(lx, 0.04, lz);
      chair.add(cl);
    }
  }
  g.add(chair);

  // Round side table + warm mug next to reading chair
  const sideTbl = new THREE.Group();
  sideTbl.position.set(2.18, y0, -2.95);
  addContactShadow(sideTbl, mats.contactShadowMat, 0.62, 0.62);
  const stTop = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.26, 0.035, 16), mats.cherryWood);
  stTop.position.y = 0.56;
  sideTbl.add(stTop);
  const stStem = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.055, 0.52, 10), mats.cherryWood);
  stStem.position.y = 0.29;
  sideTbl.add(stStem);
  const stFoot = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.2, 0.04, 14), mats.cherryWood);
  stFoot.position.y = 0.02;
  sideTbl.add(stFoot);
  const mug = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.038, 0.09, 12), mats.ceramicWhite);
  mug.position.set(0.05, 0.62, 0.04);
  sideTbl.add(mug);
  g.add(sideTbl);

  // 4. Console Writing Desk against North wall (x = -1.1, y = y0, z = -3.95, top at y0 + 0.76)
  const desk = new THREE.Group();
  desk.position.set(-1.1, y0, -3.98);
  addContactShadow(desk, mats.contactShadowMat, 1.32, 0.75);

  const dTop = new THREE.Mesh(new THREE.BoxGeometry(1.18, 0.04, 0.58), mats.cherryWood);
  dTop.position.y = 0.74;
  dTop.castShadow = true;
  desk.add(dTop);

  const dApron = new THREE.Mesh(new THREE.BoxGeometry(1.08, 0.09, 0.48), mats.darkWood);
  dApron.position.y = 0.68;
  desk.add(dApron);

  for (const lx of [-0.52, 0.52]) {
    for (const lz of [-0.23, 0.23]) {
      const dl = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.72, 0.05), mats.darkWood);
      dl.position.set(lx, 0.36, lz);
      desk.add(dl);
    }
  }
  const notebook = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.02, 0.21), mats.mattressLinen);
  notebook.position.set(0.18, 0.77, 0.05);
  notebook.rotation.y = -0.15;
  desk.add(notebook);
  g.add(desk);

  // 5. Framed Wall Paintings on Lantai 2 walls (placed cleanly on solid wall segments)
  const artCanvasMat = new THREE.MeshStandardMaterial({ color: 0x22334d, roughness: 0.42 });
  for (const [fx, fy, fz, ry] of [
    [-2.3, y0 + 1.68, 1.65, Math.PI / 2],
    [-0.15, y0 + 1.68, -4.4, 0],
  ]) {
    const art = new THREE.Group();
    const fr = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.52, 0.04), mats.darkWood);
    const cv = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.4, 0.045), artCanvasMat);
    art.add(fr, cv);
    art.position.set(fx, fy, fz);
    art.rotation.y = ry;
    g.add(art);
  }

  return batchGroupMeshes(g);
}

/**
 * Study / Classroom desks, chairs, chalkboard, cork bulletin board & wall clock (Image 1).
 */
export function buildStudyClassroomGroup(mats: SharedFurnitureMaterials): THREE.Group {
  const g = new THREE.Group();

  const buildStudyDeskUnit = (): THREE.Group => {
    const u = new THREE.Group();
    addContactShadow(u, mats.contactShadowMat, 0.95, 1.05);

    const top = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.036, 0.52), mats.oakWood);
    top.position.set(0, 0.73, 0);
    top.castShadow = true;
    top.receiveShadow = true;
    u.add(top);

    const tray = new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.09, 0.42), mats.darkSteel);
    tray.position.set(0, 0.66, 0);
    u.add(tray);

    const legGeo = new THREE.CylinderGeometry(0.016, 0.016, 0.72, 8);
    for (const lx of [-0.32, 0.32]) {
      for (const lz of [-0.21, 0.21]) {
        const leg = new THREE.Mesh(legGeo, mats.darkSteel);
        leg.position.set(lx, 0.36, lz);
        leg.castShadow = true;
        u.add(leg);
      }
    }

    const seat = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.03, 0.4), mats.oakWood);
    seat.position.set(0, 0.44, 0.42);
    seat.castShadow = true;
    seat.receiveShadow = true;
    u.add(seat);

    const back = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.22, 0.028), mats.oakWood);
    back.position.set(0, 0.68, 0.61);
    back.castShadow = true;
    u.add(back);

    const cLegGeo = new THREE.CylinderGeometry(0.014, 0.014, 0.44, 8);
    for (const cx of [-0.18, 0.18]) {
      for (const cz of [0.25, 0.58]) {
        const cLeg = new THREE.Mesh(cLegGeo, mats.darkSteel);
        cLeg.position.set(cx, 0.22, cz);
        u.add(cLeg);
      }
    }
    for (const cx of [-0.18, 0.18]) {
      const spine = new THREE.Mesh(
        new THREE.CylinderGeometry(0.013, 0.013, 0.28, 8),
        mats.darkSteel,
      );
      spine.position.set(cx, 0.56, 0.6);
      u.add(spine);
    }

    return u;
  };

  const cols = [6.35, 8.25];
  const rows = [-2.55, -0.95, 0.65];
  for (const dx of cols) {
    for (const dz of rows) {
      const desk = buildStudyDeskUnit();
      desk.position.set(dx, 0, dz);
      g.add(desk);
    }
  }

  const boardFrame = new THREE.Mesh(new THREE.BoxGeometry(2.8, 1.18, 0.05), mats.oakWood);
  boardFrame.position.set(7.3, 1.62, -4.39);
  g.add(boardFrame);

  const slateBoard = new THREE.Mesh(
    new THREE.BoxGeometry(2.68, 1.06, 0.055),
    new THREE.MeshStandardMaterial({
      color: 0x1d332b,
      roughness: 0.68,
      metalness: 0.05,
    }),
  );
  slateBoard.position.set(7.3, 1.62, -4.38);
  g.add(slateBoard);

  const clockRim = new THREE.Mesh(
    new THREE.CylinderGeometry(0.18, 0.18, 0.04, 20),
    mats.darkSteel,
  );
  clockRim.rotation.x = Math.PI / 2;
  clockRim.position.set(7.3, 2.48, -4.39);
  g.add(clockRim);

  const clockFace = new THREE.Mesh(
    new THREE.CylinderGeometry(0.155, 0.155, 0.046, 20),
    mats.ceramicWhite,
  );
  clockFace.rotation.x = Math.PI / 2;
  clockFace.position.set(7.3, 2.48, -4.385);
  g.add(clockFace);

  const hourHand = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.09, 0.01), mats.darkSteel);
  hourHand.position.set(7.33, 2.46, -4.355);
  hourHand.rotation.z = -2.4;
  g.add(hourHand);

  const minHand = new THREE.Mesh(new THREE.BoxGeometry(0.01, 0.12, 0.01), mats.darkSteel);
  minHand.position.set(7.31, 2.52, -4.355);
  minHand.rotation.z = -0.35;
  g.add(minHand);

  return batchGroupMeshes(g);
}
