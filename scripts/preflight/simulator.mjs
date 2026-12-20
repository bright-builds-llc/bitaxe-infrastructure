// Run in a fresh Chrome context before any page scripts. No Web Serial API call reaches the OS.
import { rehearsalWorkerInput } from "../../../bitaxe-turnstile-system/web/production-path-rehearsal-device";
import { workerSerialTestRuntime } from "../../../bitaxe-turnstile-system/web/webserial-worker-port";

const { worker, log } = rehearsalWorkerInput({
  miner: { start: (settings) => window.simulatedStart(settings), stop: () => window.simulatedStop() },
  acquireLock: async () => () => {},
  maybeRestoreConfirmationMilliseconds: 500,
});
const serial = worker[workerSerialTestRuntime].runtime.serial;
Object.defineProperty(navigator, "serial", { value: serial, configurable: false, writable: false });
window.readSimulation = () => ({
  simulated: navigator.serial === serial,
  commands: log.commands.slice(-6),
  leases: log.leasesStarted,
  renewals: log.renewals,
  rejections: log.startRejections,
  restored: log.restorationReason,
  closed: log.portClosed,
});
