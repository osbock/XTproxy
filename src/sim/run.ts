/** Runs the simulated F2 on this Mac only, on the ports a real one uses. */
import { SimulatedF2 } from "./f2.ts";

const sim = await SimulatedF2.start({ wsPort: 28900, udpPorts: [25353, 25454] });
console.log(`Simulated F2 running on this Mac. In another terminal:
  npm run laser -- status 127.0.0.1
  npm run laser -- watch 127.0.0.1
It pretends to run a job every 15 seconds. Press Control-C to stop.`);
const loop = setInterval(() => void sim.playJob(2000), 15_000);
process.on("SIGINT", () => {
  clearInterval(loop);
  if (sim.violations.length) console.log("Requests that were not read-only:", sim.violations);
  void sim.stop().then(() => process.exit(0));
});
