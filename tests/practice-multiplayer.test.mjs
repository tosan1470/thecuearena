import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import * as model from "../src/poolModel.mjs";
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

test("aim preview is read-only, validated against the current seat and turn, and cleared on transitions", () => {
  const game = new PracticeMatch(0);
  assert.equal(game.snapshot("TEST",1,1).aimPreview,null);
  game.begin(0);
  const start = game.snapshot("TEST",2,2);
  assert.deepEqual(start.aimPreview,{angle:0,power:0});
  const aim = {type:"aim",epoch:game.controlEpoch,angle:-0.65,power:74};
  assert.throws(()=>game.act(2,aim,100),/not your turn/);
  assert.throws(()=>game.act(1,{...aim,angle:Infinity},100),/Invalid aim/);
  assert.throws(()=>game.act(1,{...aim,power:101},100),/Invalid aim/);
  game.act(1,aim,100);
  const preview=game.snapshot("TEST",3,2);
  assert.ok(Math.abs(preview.aimPreview.angle-aim.angle)<1e-12);
  assert.equal(preview.aimPreview.power,74);
  assert.deepEqual(preview.balls,start.balls);
  assert.equal(preview.phase,"ready");assert.equal(preview.controlEpoch,start.controlEpoch);
  assert.equal(game.deadline,30000);
  game.act(1,{...aim,power:0},110);
  assert.equal(game.snapshot("TEST",4,2).aimPreview.power,0);
  game.act(1,{type:"shoot",epoch:aim.epoch,power:100,angle:0,spin:{x:0,y:0}},120);
  assert.equal(game.snapshot("TEST",5,2).aimPreview,null);
  assert.throws(()=>game.act(1,aim,130),/not ready/);
  // A new turn gets its own default aiming line; an old preview can't leak.
  game.startTurn(1,"New turn");
  assert.throws(()=>game.act(1,aim,140),/turn has changed/);
  assert.equal(game.snapshot("TEST",6,2).aimPreview.power,0);
  game.startTurn(2,"Ball in hand",{ballInHand:true});
  assert.equal(game.snapshot("TEST",7,2).aimPreview,null);
  game.act(2,{type:"place",epoch:game.controlEpoch,x:game.headX,y:game.tY},150);
  assert.equal(game.snapshot("TEST",8,2).aimPreview.power,0);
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
    const aim={type:"aim",epoch:two.snapshot.controlEpoch,angle:0.35,power:67};
    assert.equal((await call(path+"/action",two.token,aim)).status,403);
    const aimAccepted=await call(path+"/action",one.token,aim);
    assert.equal(aimAccepted.status,200);
    assert.equal(aimAccepted.data.aimPreview.power,67);
    const aimFrame=await reader.read();
    assert.match(new TextDecoder().decode(aimFrame.value),/"aimPreview":\{"angle":[0-9.]+,"power":67\}/);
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

test("waiting screen renders the remote cue and power without allowing input or echoing a preview", async () => {
  const source=readFileSync(new URL("../src/PoolGame.jsx",import.meta.url),"utf8");
  const sceneCode=source.slice(source.indexOf("    class PoolScene"),source.indexOf("    Object.assign(PoolScene.prototype"));
  const noop=()=>{};
  const graphics=new Proxy({}, {get:()=>()=>graphics});
  const image=(x,y)=>({x,y,active:true,visible:true,
    setPosition(x,y){this.x=x;this.y=y;return this;},
    setDepth(){return this;},setActive(v){this.active=v;return this;},
    setVisible(v){this.visible=v;return this;},setAlpha(){return this;},setScale(){return this;}});
  const Phaser={Scene:class {constructor(){this.add={graphics:()=>graphics,image};this.input={on:noop};}},
    Math:{Clamp:model.clamp}};
  const refs={onlineRef:{current:null},sceneRef:{current:null},spinRef:{current:{x:0,y:0}}};
  let ui={p1:{},p2:{}};
  const hooks={...refs,setUi:fn=>{ui=fn(ui);},resetSpin:noop,playBallHit:noop,playWallBounce:noop,playPocket:noop};
  const args={...model,Phaser,...hooks};
  const Scene=new Function(...Object.keys(args),sceneCode+
    "\nObject.assign(PoolScene.prototype,poolModel);return PoolScene;")(...Object.values(args));
  Scene.prototype.buildTable=noop;
  const game=new PracticeMatch(0);game.begin(0);
  let sent=0;
  const net={seat:2,connected:true,snapshot:game.snapshot("TEST",1,2),
    sendPreview:async()=>{sent++;},sendAction:async()=>{assert.fail("Waiting player must not send shots");}};
  refs.onlineRef.current=net;
  const view=new Scene();view.create();
  let drawn;
  const originalDraw=view.drawAim.bind(view);
  view.drawAim=(angle,power)=>{drawn={angle,power};originalDraw(angle,power);};
  assert.equal(view.canAim(),false);
  game.act(1,{type:"aim",epoch:game.controlEpoch,angle:0.7,power:80},50);
  net.snapshot=game.snapshot("TEST",2,2);
  for(let i=0;i<30;i++)view.networkStep(1/60);
  assert.ok(Math.abs(drawn.angle-0.7)<1e-5);
  assert.ok(Math.abs(drawn.power-80)<1e-3);
  assert.equal(ui.power,80);
  assert.equal(view.setShotPower(100,game.controlEpoch),false);
  assert.equal(view.shootFromMeter(100,game.controlEpoch),false);
  assert.equal(sent,0);
  game.act(1,{type:"shoot",epoch:game.controlEpoch,angle:0.7,power:80,spin:{x:0,y:0}},60);
  net.snapshot=game.snapshot("TEST",3,2);view.networkStep(1/60);
  assert.equal(view.remoteAim,null);assert.equal(ui.power,0);
  game.startTurn(2,"New turn");
  net.snapshot=game.snapshot("TEST",4,2);view.networkStep(1/60);
  assert.equal(view.canAim(),true);
  assert.equal(view.remoteAim,null);
  assert.equal(sent,1);
  await new Promise(resolve=>setImmediate(resolve));
});
