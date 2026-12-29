"use strict";
const { EventEmitter } = require("node:events");
const { StringDecoder } = require("node:string_decoder");

// JSON Lines uses LF or CRLF. Node readline also splits on the valid JSON
// string characters U+2028 and U+2029, losing complete RPC responses.
function createInterface({ input }) {
  const lines = new EventEmitter();
  const decoder = new StringDecoder("utf8");
  let parts = [], closed = false;
  const data = chunk => {
    const text = typeof chunk === "string" ? chunk : decoder.write(chunk);
    let start = 0, end;
    while (!closed && (end = text.indexOf("\n", start)) !== -1) {
      const piece = text.slice(start, end);
      const line = parts.length ? parts.join("") + piece : piece;
      parts = [];
      lines.emit("line", line.endsWith("\r") ? line.slice(0, -1) : line);
      start = end + 1;
    }
    if (!closed && start < text.length) parts.push(text.slice(start));
  };
  const error = err => lines.emit("error", err);
  const end = () => {
    const tail = parts.join("") + decoder.end();
    parts = [];
    if (tail) lines.emit("line", tail);
    lines.close();
  };
  lines.close = () => {
    if (closed) return;
    closed = true;
    parts = [];
    input.off("data", data).off("end", end).off("error", error);
    input.pause();
    lines.emit("close");
  };
  lines.pause = () => input.pause();
  lines.resume = () => { if (!closed) input.resume(); };
  input.on("error", error).on("end", end).on("data", data);
  return lines;
}

// Old Harbor peers and external clients may still use readline. Escaping
// these characters changes only the wire representation, never the value.
function stringify(value) {
  return JSON.stringify(value).replace(/[\u2028\u2029]/g, c => c === "\u2028" ? "\\u2028" : "\\u2029");
}
module.exports = { createInterface, stringify };
