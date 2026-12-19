// Paradise Role Play: web server + SA-MP query API. No dependencies, Node 18+.
// Run:  SAMP_HOST=your.server.ip SAMP_PORT=7777 node server.js
const http = require("http");
const fs = require("fs");
const path = require("path");
const dgram = require("dgram");
const dns = require("dns");

const SAMP_HOST = process.env.SAMP_HOST || "51.75.44.14";
const SAMP_PORT = parseInt(process.env.SAMP_PORT || "2210", 10);
const WEB_PORT = parseInt(process.env.PORT || "3000", 10);
const CACHE_MS = 5000;
const TIMEOUT_MS = 2500;

function lookup(host) {
  return new Promise((res, rej) =>
    dns.lookup(host, { family: 4 }, (e, addr) => (e ? rej(e) : res(addr)))
  );
}

function buildPacket(ip, port, opcode) {
  const b = Buffer.alloc(11);
  b.write("SAMP", 0, "latin1");
  ip.split(".").forEach((n, i) => b.writeUInt8(parseInt(n, 10), 4 + i));
  b.writeUInt16LE(port, 8);
  b.write(opcode, 10, "latin1");
  return b;
}

function query(ip, port, opcode) {
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket("udp4");
    const packet = buildPacket(ip, port, opcode);
    const t0 = Date.now();
    const timer = setTimeout(() => {
      sock.close();
      reject(new Error("timeout"));
    }, TIMEOUT_MS);
    sock.on("message", (msg) => {
      clearTimeout(timer);
      sock.close();
      resolve({ msg, ping: Date.now() - t0 });
    });
    sock.on("error", (e) => {
      clearTimeout(timer);
      try { sock.close(); } catch (_) {}
      reject(e);
    });
    sock.send(packet, port, ip);
  });
}

function readStr(buf, off, lenBytes) {
  const len = lenBytes === 4 ? buf.readUInt32LE(off) : buf.readUInt8(off);
  const start = off + lenBytes;
  return { s: buf.toString("latin1", start, start + len), next: start + len };
}

function parseInfo(msg) {
  let o = 11;
  const password = msg.readUInt8(o) === 1; o += 1;
  const players = msg.readUInt16LE(o); o += 2;
  const maxPlayers = msg.readUInt16LE(o); o += 2;
  let r = readStr(msg, o, 4); const hostname = r.s; o = r.next;
  r = readStr(msg, o, 4); const gamemode = r.s; o = r.next;
  r = readStr(msg, o, 4); const language = r.s;
  return { password, players, maxPlayers, hostname, gamemode, language };
}

function parseDetailed(msg) {
  let o = 11;
  const count = msg.readUInt16LE(o); o += 2;
  const list = [];
  for (let i = 0; i < count; i++) {
    const id = msg.readUInt8(o); o += 1;
    const r = readStr(msg, o, 1); o = r.next;
    const score = msg.readInt32LE(o); o += 4;
    const ping = msg.readUInt32LE(o); o += 4;
    list.push({ id, name: r.s, score, ping });
  }
  return list;
}

let cache = { at: 0, data: null };

async function getStatus() {
  if (cache.data && Date.now() - cache.at < CACHE_MS) return cache.data;
  let data;
  try {
    const ip = await lookup(SAMP_HOST);
    const info = await query(ip, SAMP_PORT, "i");
    const parsed = parseInfo(info.msg);
    let players = [];
    // The server disables the player list above 100 players.
    if (parsed.players > 0 && parsed.players <= 100) {
      try { players = parseDetailed((await query(ip, SAMP_PORT, "d")).msg); } catch (_) {}
    }
    data = { online: true, ping: info.ping, address: `${SAMP_HOST}:${SAMP_PORT}`, ...parsed, list: players, updated: Date.now() };
  } catch (e) {
    data = { online: false, address: `${SAMP_HOST}:${SAMP_PORT}`, error: e.message, updated: Date.now() };
  }
  cache = { at: Date.now(), data };
  return data;
}

// index.html may sit next to server.js or inside ./public. Only this one file is served.
const INDEX = (() => {
  for (const dir of [__dirname, path.join(__dirname, "public")]) {
    try {
      const f = fs.readdirSync(dir).filter((n) => /^index.*\.html$/i.test(n)).sort()[0];
      if (f) return path.join(dir, f);
    } catch (_) {}
  }
  return null;
})();

http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/api/status") {
    const d = await getStatus();
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    return res.end(JSON.stringify(d));
  }
  if (url.pathname === "/" && INDEX) {
    return fs.readFile(INDEX, (err, buf) => {
      if (err) { res.writeHead(500); return res.end("Error"); }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(buf);
    });
  }
  res.writeHead(404);
  res.end("Not found");
}).listen(WEB_PORT, () => console.log(`Site: http://localhost:${WEB_PORT}  |  SA-MP: ${SAMP_HOST}:${SAMP_PORT}  |  index: ${INDEX || "NOT FOUND"}`));
