/**
 * RaceBench demo fixture — a tiny Express API with PLANTED concurrency bugs.
 * Port 3113. All state is in-memory.
 *
 * Buggy endpoints (read-modify-write / check-then-act across an await):
 *   POST /api/counter/increment  — parallel increments get lost
 *   POST /api/coupon/redeem      — limited stock can be oversold
 * Correct endpoints (atomic in a single-threaded runtime):
 *   POST /api/counter/atomic     — synchronous += 1
 *   POST /api/coupon/redeem-safe — synchronous check + decrement
 *   POST /api/code/mint          — parallel mints duplicate codes (RB-003)
 *   POST /api/code/mint-safe      — synchronous sequence, unique codes
 *   POST /api/version/bump       — synchronous version counter (monotonic demo)
 */
import express from "express";

const PORT = 3113;

interface State {
  counter: number;
  atomic: number;
  stock: number;
  safeStock: number;
  version: number;
  codeSeq: number;
  codeSeqSafe: number;
}

let state: State = { counter: 0, atomic: 0, stock: 5, safeStock: 5, version: 0, codeSeq: 0, codeSeqSafe: 0 };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const app = express();
app.use(express.json());

app.post("/api/test/reset", (req, res) => {
  const stock = typeof req.body?.stock === "number" ? req.body.stock : 5;
  state = { counter: 0, atomic: 0, stock, safeStock: stock, version: 0, codeSeq: 0, codeSeqSafe: 0 };
  res.json({ ok: true, state });
});

// PLANTED BUG: read-modify-write split across an await — parallel increments clobber each other.
app.post("/api/counter/increment", async (_req, res) => {
  const c = state.counter;
  await sleep(5);
  state.counter = c + 1;
  res.json({ ok: true });
});

// CORRECT: synchronous mutation, no await between read and write.
app.post("/api/counter/atomic", (_req, res) => {
  state.atomic += 1;
  res.json({ ok: true });
});

// PLANTED BUG: check-then-act across an await — stock can go negative / oversell.
app.post("/api/coupon/redeem", async (_req, res) => {
  if (state.stock <= 0) return res.status(409).json({ error: "sold out" });
  await sleep(5);
  state.stock -= 1;
  return res.json({ ok: true, remaining: state.stock });
});

// CORRECT: check + act synchronously in one tick — safe in single-threaded Node.
app.post("/api/coupon/redeem-safe", (_req, res) => {
  if (state.safeStock <= 0) return res.status(409).json({ error: "sold out" });
  state.safeStock -= 1;
  return res.json({ ok: true });
});

// PLANTED BUG: read-modify-write id generation — parallel mints reuse the same sequence slot.
app.post("/api/code/mint", async (_req, res) => {
  const n = state.codeSeq;
  await sleep(5);
  state.codeSeq = n + 1;
  res.json({ ok: true, code: `RB-${n}` });
});

// CORRECT: synchronous bump — one unique code per 2xx under single-threaded Node.
app.post("/api/code/mint-safe", (_req, res) => {
  state.codeSeqSafe += 1;
  res.json({ ok: true, code: `RB-S-${state.codeSeqSafe}` });
});

// CORRECT: synchronous version bump for monotonic invariant demo (second run after reset violates memory).
app.post("/api/version/bump", (_req, res) => {
  state.version += 1;
  res.json({ ok: true, version: state.version });
});

app.get("/api/state", (_req, res) => {
  res.json(state);
});

app.listen(PORT, "127.0.0.1", () => {
  console.log(`demo-races listening on 3113`);
});
