// 컴퓨터가 수를 생각하는 동안 화면이 멈추지 않도록 따로 돌리는 작업자
importScripts('engine.js');
onmessage = function (e) {
    var d = e.data || {};
    var st = ChessCore.replay(d.moves || [], true);
    var m = ChessCore.think(st, d.opts || {});
    postMessage({ id: d.id, uci: m ? ChessCore.uci(m) : null });
};
