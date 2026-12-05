import * as THREE from 'three';
import { type SelectedEntity } from '../store/worldStore.js';

export interface InputPickerTargetGroups {
  agents: THREE.Object3D;
  caravans: THREE.Object3D;
  lootBags: THREE.Object3D;
  structures: THREE.Object3D;
}

const CLICK_DRAG_THRESHOLD_PX = 6;

function extractSelectionFromObject(obj: THREE.Object3D | null): SelectedEntity | null {
  let cursor: THREE.Object3D | null = obj;
  while (cursor) {
    const kind: unknown = cursor.userData.entityKind;
    const id: unknown = cursor.userData.entityId;
    if (
      typeof id === 'string' &&
      (kind === 'agent' || kind === 'structure' || kind === 'caravan' || kind === 'loot')
    ) {
      return { kind, id };
    }
    cursor = cursor.parent;
  }
  return null;
}

/**
 * Raycaster click picker that cleanly distinguishes clicks from OrbitControls camera drags.
 */
export class InputPicker {
  private readonly domElement: HTMLElement;
  private readonly camera: THREE.Camera;
  private readonly targets: InputPickerTargetGroups;
  private readonly onSelect: (entity: SelectedEntity | null) => void;

  private readonly raycaster = new THREE.Raycaster();
  private readonly pointerNdc = new THREE.Vector2();

  private downX = 0;
  private downY = 0;
  private activePointerId: number | null = null;
  private dragged = false;

  constructor(
    domElement: HTMLElement,
    camera: THREE.Camera,
    targets: InputPickerTargetGroups,
    onSelect: (entity: SelectedEntity | null) => void,
  ) {
    this.domElement = domElement;
    this.camera = camera;
    this.targets = targets;
    this.onSelect = onSelect;

    this.domElement.addEventListener('pointerdown', this.handlePointerDown);
    this.domElement.addEventListener('pointermove', this.handlePointerMove);
    this.domElement.addEventListener('pointerup', this.handlePointerUp);
    this.domElement.addEventListener('pointercancel', this.handlePointerCancel);
  }

  dispose(): void {
    this.domElement.removeEventListener('pointerdown', this.handlePointerDown);
    this.domElement.removeEventListener('pointermove', this.handlePointerMove);
    this.domElement.removeEventListener('pointerup', this.handlePointerUp);
    this.domElement.removeEventListener('pointercancel', this.handlePointerCancel);
  }

  private readonly handlePointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    if (this.activePointerId !== null) {
      // Multi-touch gesture (pinch/pan) cancels pending single click
      this.dragged = true;
      return;
    }
    this.activePointerId = event.pointerId;
    this.dragged = false;
    this.downX = event.clientX;
    this.downY = event.clientY;
  };

  private readonly handlePointerMove = (event: PointerEvent): void => {
    if (this.activePointerId !== event.pointerId || this.dragged) return;
    const dist = Math.hypot(event.clientX - this.downX, event.clientY - this.downY);
    if (dist > CLICK_DRAG_THRESHOLD_PX) {
      this.dragged = true;
    }
  };

  private readonly handlePointerCancel = (event: PointerEvent): void => {
    if (this.activePointerId === event.pointerId) {
      this.activePointerId = null;
      this.dragged = false;
    }
  };

  private readonly handlePointerUp = (event: PointerEvent): void => {
    if (this.activePointerId !== event.pointerId || event.button !== 0) return;
    this.activePointerId = null;

    const endDist = Math.hypot(event.clientX - this.downX, event.clientY - this.downY);
    if (this.dragged || endDist > CLICK_DRAG_THRESHOLD_PX) {
      this.dragged = false;
      return;
    }

    const rect = this.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    this.pointerNdc.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNdc.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);

    // Priority order: Agent > Caravan > LootBag > Structure
    const orderedGroups: THREE.Object3D[] = [
      this.targets.agents,
      this.targets.caravans,
      this.targets.lootBags,
      this.targets.structures,
    ];

    for (const group of orderedGroups) {
      const hits = this.raycaster.intersectObject(group, true);
      for (const hit of hits) {
        if (!hit.object.visible) continue;
        const selection = extractSelectionFromObject(hit.object);
        if (selection) {
          this.onSelect(selection);
          return;
        }
      }
    }

    this.onSelect(null);
  };
}
