import { serializeBuiltVehicleRig, type VehicleWorkerRequest, type VehicleWorkerResponse } from '../engine/vehicleBuildCodec';
import { buildProceduralVehicle } from '../engine/vehicleBuilder';

interface WorkerScopeLike {
  onmessage: ((event: MessageEvent<VehicleWorkerRequest>) => void) | null;
  postMessage: (message: VehicleWorkerResponse, transfer?: Transferable[]) => void;
}

const workerScope = globalThis as unknown as WorkerScopeLike;

workerScope.onmessage = (event: MessageEvent<VehicleWorkerRequest>) => {
  const { requestId, loadout, offsets } = event.data;
  try {
    const rig = buildProceduralVehicle(loadout, offsets);
    try {
      const { payload, transfer } = serializeBuiltVehicleRig(rig);
      workerScope.postMessage({ requestId, payload }, transfer);
    } finally {
      rig.dispose();
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    workerScope.postMessage({ requestId, error: message });
  }
};
