// Shared by the dev scripts: the Agent Bridge executable (built from source
// with cargo), and Chrome's native messaging framing.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const BRIDGE_DIR = path.join(ROOT, "agent-bridge");

/** Build Agent Bridge (debug, unless `release`) and return the executable's path. */
export function buildBridge({ release = false, env = {}, target } = {}) {
  const args = ["build", "--quiet", ...(release ? ["--release"] : []), ...(target ? ["--target", target] : [])];
  const r = spawnSync("cargo", args, { cwd: BRIDGE_DIR, env: { ...process.env, ...env }, stdio: "inherit" });
  if (r.status !== 0) throw new Error("cargo build failed");
  const dir = path.join(BRIDGE_DIR, "target", ...(target ? [target] : []), release ? "release" : "debug");
  return path.join(dir, process.platform === "win32" ? "eyepatch-agent-bridge.exe" : "eyepatch-agent-bridge");
}

/** Frame one message. */
export function encode(msg) {
  const body = Buffer.from(JSON.stringify(msg));
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  return Buffer.concat([head, body]);
}

/** Turns a byte stream back into messages, joining chunked ones. */
export class Decoder {
  buf = Buffer.alloc(0);
  parts = new Map();
  push(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    const out = [];
    while (this.buf.length >= 4 && this.buf.length >= 4 + this.buf.readUInt32LE(0)) {
      const n = this.buf.readUInt32LE(0);
      const msg = JSON.parse(this.buf.subarray(4, 4 + n).toString("utf8"));
      this.buf = this.buf.subarray(4 + n);
      if (msg.type !== "chunk") {
        out.push(msg);
        continue;
      }
      const joined = (this.parts.get(msg.id) ?? "") + msg.data;
      if (msg.last) {
        this.parts.delete(msg.id);
        out.push(JSON.parse(joined));
      } else this.parts.set(msg.id, joined);
    }
    return out;
  }
}
