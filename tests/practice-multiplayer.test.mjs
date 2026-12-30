import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { PracticeMatch, createPracticeApi } from "../backend/practice-server.mjs";
import { PHYSICS_DT, shotSpeed } from "../src/poolModel.mjs";

test("shared server simulation accepts a valid break and settles every ball", () => {
  const game = new PracticeMatch(0);
  assert.equal(game.phase, "waiting");
  game.begin(0);
  assert.equal(game.phase, "ready");
  assert.equal(game.cueBall.x, 295);
  assert.equal(game.balls.length, 15);
  assert.throws(() => game.act(2, { type: "shoot", epoch: 1, power: 100, angle: 0, spin: { x: 0, y: 0 } }, 1), /not your turn/);
  assert.throws(() => game.act(1, { type: "shoot", epoch: 1, power: 500, angle: 0, spin: { x: 0, y: 0 } }, 2), /Invalid shot/);
  game.act(1, { type: "shoot", epoch: 1, power: 100, angle: 0, spin: { x: 0, y: 0 } }, 3);
  assert.equal(game.phase, "moving");
  assert.equal(game.cueAnimShot.spd, shotSpeed(100, true));
  assert.throws(() => game.act(1, { type: "shoot", epoch: 1, power: 100, angle: 0, spin: { x: 0, y: 0 } }, 4), /not ready/);
  let t = 4;
  while (game.phase === "moving" && t < 25000) {
    t += 16.6667;
    game.advance(t);
    for (const b of [game.cueBall, ...game.balls]) {
      assert.ok(Number.isFinite(b.x + b.y + b.vx + b.vy));
    }
  }
  assert.notEqual(game.phase, "moving");
  assert.equal(game.shotLog.length, 1);
  assert.equal(game.shotLog[0].firstHit, 1);
  assert.equal(game.controlEpoch, 2);
  for (const b of [game.cueBall, ...game.balls]) if (b.active) {
    assert.equal(b.vx, 0); assert.equal(b.vy, 0);
  }
  assert.throws(() => game.act(game.currentPlayer, { type: "shoot", epoch: 1, power: 100, angle: 0, spin: { x: 0, y: 0 } }, t+1), /turn has changed/);
});

test("one server clock decides turns and validates ball-in-hand", () => {
  const game = new PracticeMatch(0);
  game.begin(0);
  game.advance(30001);
  assert.equal(game.currentPlayer, 2);
  assert.equal(game.controlEpoch, 2);
  game.startTurn(1, "Test scratch", { ballInHand: true, zone: { maxX: game.headX } });
  assert.equal(game.phase, "placing");
  assert.throws(() => game.act(1, {type: "place", epoch: game.controlEpoch, x: game.right, y: game.tY}, 30002), /valid cue-ball/);
  assert.throws(() => game.act(2, {type: "place", epoch: game.controlEpoch, x: game.headX, y: game.tY}, 30002), /not your turn/);
  game.act(1, {type: "place", epoch: game.controlEpoch, x: game.headX-30, y: game.tY}, 30002);
  assert.equal(game.phase,"ready");
  assert.equal(game.cueBall.x,game.headX-30);
});

test("two clients receive identical server state, each authenticated seat is enforced, and SSE updates", async () => {
  let now = 100000;
  const api = createPracticeApi({ now: () => now, autoTick: false });
  const server = createServer((req,res) => api.middleware(req,res));
  await new Promise(resolve => server.listen(0,"127.0.0.1",resolve));
  const base = "http://127.0.0.1:" + server.address().port + "/api/practice/rooms";
  const call = async (path, token, body) => {
    const res = await fetch(base+path,{method: body===undefined?"GET":"POST",headers:{
      ...(token?{Authorization:"Bearer "+token}:{}),...(body!==undefined?{"Content-Type":"application/json"}:{})},
      ...(body!==undefined?{body:JSON.stringify(body)}:{})});
    return {status:res.status,data:await res.json()};
  };
  const abort = new AbortController();
  let reader;
  try {
    const created=await call("",null,{});
    assert.equal(created.status,201);
    const one=created.data; assert.equal(one.seat,1); assert.equal(one.snapshot.phase,"waiting");
    const path="/"+one.roomId;
    assert.equal((await call(path+"/state","wrong-token")).status,401);
    const joined=await call(path+"/join",null,{});
    assert.equal(joined.status,200);
    const two=joined.data;assert.equal(two.seat,2);assert.notEqual(one.token,two.token);
    assert.equal(two.snapshot.phase,"ready");
    assert.equal((await call(path+"/join",null,{})).status,409);
    const stream=await fetch(base+path+"/events",{headers:{Authorization:"Bearer "+two.token},signal:abort.signal});
    assert.equal(stream.status,200);reader=stream.body.getReader();
    const first=await reader.read();assert.match(new TextDecoder().decode(first.value),/"phase":"ready"/);
    const shot={type:"shoot",epoch:two.snapshot.controlEpoch,power:100,angle:0,spin:{x:0,y:0}};
    assert.equal((await call(path+"/action",two.token,shot)).status,403);
    assert.equal((await call(path+"/action",one.token,{...shot,power:101})).status,400);
    const accepted=await call(path+"/action",one.token,shot);assert.equal(accepted.status,200);assert.equal(accepted.data.phase,"moving");
    const frame=await reader.read();assert.match(new TextDecoder().decode(frame.value),/"phase":"moving"/);
    assert.equal((await call(path+"/action",one.token,shot)).status,409);
    let settled;
    for(let i=0;i<1500;i++){now+=16.6667;api.tick();if(i%30===0){const snap=await call(path+"/state",one.token);if(snap.data.phase!=="moving"){settled=snap.data;break}}}
    assert.ok(settled);
    const a=(await call(path+"/state",one.token)).data,b=(await call(path+"/state",two.token)).data;
    assert.deepEqual(a.balls,b.balls);assert.equal(a.turn,b.turn);assert.equal(a.controlEpoch,b.controlEpoch);
    assert.deepEqual(a.p1,b.p1);assert.deepEqual(a.p2,b.p2);
    assert.equal((await call(path+"/action",one.token,{...shot,epoch:1})).status,a.turn===1?409:403);
  } finally {
    abort.abort();if(reader) await reader.cancel().catch(()=>{});
    api.close();server.closeAllConnections?.();await new Promise(resolve=>server.close(resolve));
  }
});
