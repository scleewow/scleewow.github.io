// 컴퓨터가 수를 생각하는 동안 화면이 멈추지 않도록 따로 돌리는 작업자
importScripts('engine.js');
onmessage = function (e) {
    var d = e.data || {};
    var st = JanggiCore.replay(d.moves || [], { free: true, setup: d.setup || {} });
    var m = JanggiCore.think(st, d.opts || {});
    postMessage({ id: d.id, uci: m ? JanggiCore.uci(m) : null });
};
