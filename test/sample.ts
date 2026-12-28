/** A made-up job, so no real design or device details are in the repo. */
export function tar(files: Record<string, string>): Uint8Array {
  const parts: Buffer[] = [];
  for (const [name, content] of Object.entries(files)) {
    const body = Buffer.from(content);
    const h = Buffer.alloc(512);
    h.write(name, 0);
    h.write(body.length.toString(8).padStart(11, "0"), 124);
    h.fill(" ", 148, 156);
    h.write("0", 156);
    h.write(h.reduce((a, b) => a + b, 0).toString(8).padStart(6, "0") + "\0 ", 148);
    parts.push(h, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  return Buffer.concat([...parts, Buffer.alloc(1024)]);
}

export const MOTION = `# gc={"size":{"w":115,"h":115}}
G90
G198 P78 "M9064 X99 B3"
M4 S0
G0 F180000
G1F6000S0
G0X10Y20
G1X20S350
G1Y21S0
G1X10S100
M6 P1
`;
const DESCRIPTION = JSON.stringify({
  mode: "LASER_PLANE", light: "blue", create_time: "2026/01/02 03:04:05", material: 7,
  processingParams: [
    { processingType: "FILL_VECTOR_ENGRAVING", processingLightSource: "blue", power: 35, speed: 100, repeat: 1, density: 100 },
    { processingType: "HIDDEN", processIgnore: true },
  ],
  deviceInfo: { machineType: "GS006", version: "40.1", power: [5, 15], snCode: "SECRET-SN", ip: "10.9.8.7", mac: "AA:BB" },
});
export const sample = (motion = MOTION) =>
  tar({ "preview.jpg": "jpg", "border.gcode": "G1X5S42F100", "motion.gcode": motion, "description.json": DESCRIPTION });
