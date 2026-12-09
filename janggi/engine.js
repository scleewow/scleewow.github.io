// ===== 전통 장기 엔진: 규칙 + 컴퓨터(AI) =====
// 화면(index.html)과 AI 작업자(ai-worker.js)가 함께 씁니다.
// 판: 9줄(가로, a~i) × 10줄(세로, 0~9). 칸 번호 s = 행 * 9 + 열, 0행이 맨 위(한 진영), 9행이 맨 아래(초 진영)
// 기물: 대문자 = 초(먼저 둠, 'w'), 소문자 = 한('b')
//   K 궁(楚/漢)  A 사(士)  R 차(車)  C 포(包)  H 마(馬)  E 상(象)  P 졸(卒)/병(兵)
var JanggiCore = (function () {
    'use strict';
    var FILES = 'abcdefghi';
    var VAL = { r: 1300, c: 700, h: 500, e: 300, a: 300, p: 200, k: 0 };
    // 상차림 (자기 쪽에서 봤을 때 왼쪽부터 마/상 순서)
    var SETUPS = { msms: '마상마상', smsm: '상마상마', mssm: '마상상마', smms: '상마마상' };

    function idx(r, f) { return r * 9 + f; }
    function onBoard(r, f) { return r >= 0 && r < 10 && f >= 0 && f < 9; }
    function inPalace(r, f) { return f >= 3 && f <= 5 && (r <= 2 || r >= 7); }
    function colorOf(p) { return p === '' ? '' : (p < 'a' ? 'w' : 'b'); }
    function low(p) { return p.toLowerCase(); }

    // ---- 미리 계산한 이동표 ----
    var ORTH = [[-1, 0], [1, 0], [0, -1], [0, 1]];
    var RAYS = [], DIAG = [], DIAGRAY = [], HORSE = [], ELE = [], STEP4 = [];
    (function () {
        var centers = [[1, 4], [8, 4]];
        for (var s = 0; s < 90; s++) {
            var r = (s / 9) | 0, f = s % 9, i, d;
            RAYS[s] = []; DIAG[s] = []; DIAGRAY[s] = []; HORSE[s] = []; ELE[s] = []; STEP4[s] = [];
            for (i = 0; i < 4; i++) {
                d = ORTH[i];
                var ray = [], rr = r + d[0], ff = f + d[1];
                while (onBoard(rr, ff)) { ray.push(idx(rr, ff)); rr += d[0]; ff += d[1]; }
                RAYS[s].push(ray);
                if (onBoard(r + d[0], f + d[1])) STEP4[s].push(idx(r + d[0], f + d[1]));
                // 마: 한 칸 직진(막히면 못 감) 후 대각선 한 칸
                var br = r + d[0], bf = f + d[1];
                if (onBoard(br, bf)) {
                    var px = d[0] === 0 ? [[-1, 0], [1, 0]] : [[0, -1], [0, 1]];
                    for (var j = 0; j < 2; j++) {
                        var tr = br + d[0] + px[j][0], tf = bf + d[1] + px[j][1];
                        if (onBoard(tr, tf)) HORSE[s].push({ b: idx(br, bf), t: idx(tr, tf) });
                        // 상: 한 칸 직진 후 대각선 두 칸 (중간 두 칸 모두 비어야 함)
                        var e1r = br + d[0] + px[j][0], e1f = bf + d[1] + px[j][1];
                        var etr = e1r + d[0] + px[j][0], etf = e1f + d[1] + px[j][1];
                        if (onBoard(etr, etf)) ELE[s].push({ b1: idx(br, bf), b2: idx(e1r, e1f), t: idx(etr, etf) });
                    }
                }
            }
            // 궁성 대각선
            for (i = 0; i < 2; i++) {
                var cr = centers[i][0], cf = centers[i][1];
                var corners = [[cr - 1, cf - 1], [cr - 1, cf + 1], [cr + 1, cf - 1], [cr + 1, cf + 1]];
                if (r === cr && f === cf) {
                    corners.forEach(function (c) { DIAG[s].push(idx(c[0], c[1])); DIAGRAY[s].push([idx(c[0], c[1])]); });
                }
                corners.forEach(function (c) {
                    if (r === c[0] && f === c[1]) {
                        DIAG[s].push(idx(cr, cf));
                        DIAGRAY[s].push([idx(cr, cf), idx(2 * cr - c[0], 2 * cf - c[1])]);
                    }
                });
            }
        }
    })();

    function initial(setW, setB) {
        var b = [], i;
        for (i = 0; i < 90; i++) b.push('');
        // 한 (위쪽)
        b[idx(0, 0)] = 'r'; b[idx(0, 8)] = 'r'; b[idx(0, 3)] = 'a'; b[idx(0, 5)] = 'a'; b[idx(1, 4)] = 'k';
        b[idx(2, 1)] = 'c'; b[idx(2, 7)] = 'c';
        [0, 2, 4, 6, 8].forEach(function (f) { b[idx(3, f)] = 'p'; });
        // 초 (아래쪽)
        b[idx(9, 0)] = 'R'; b[idx(9, 8)] = 'R'; b[idx(9, 3)] = 'A'; b[idx(9, 5)] = 'A'; b[idx(8, 4)] = 'K';
        b[idx(7, 1)] = 'C'; b[idx(7, 7)] = 'C';
        [0, 2, 4, 6, 8].forEach(function (f) { b[idx(6, f)] = 'P'; });
        var place = function (set, row, files, upper) {
            set = SETUPS[set] ? set : 'msms';
            for (var k = 0; k < 4; k++) {
                var ch = set[k] === 'm' ? 'h' : 'e';
                b[idx(row, files[k])] = upper ? ch.toUpperCase() : ch;
            }
        };
        place(setW, 9, [1, 2, 6, 7], true);   // 초: 자기 왼쪽 = a줄 쪽
        place(setB, 0, [7, 6, 2, 1], false);  // 한: 자기 왼쪽 = i줄 쪽 (마주 보므로)
        var st = { b: b, turn: 'w', kw: idx(8, 4), kb: idx(1, 4), hist: [], sans: [], keys: [], setup: { w: setW, b: setB } };
        st.keys.push(posKey(st));
        return st;
    }

    // ---- 반복수 ----
    // 같은 모양(말 배치 + 둘 차례)이 이미 두 번 나왔으면, 세 번째로 만드는 수는 둘 수 없다.
    function posKey(st) { return st.b.join(',') + st.turn; }
    function isRepeat(st, m) {
        if (!st.keys) return false;
        var u = make(st, m), k = posKey(st), c = 0;
        unmake(st, m, u);
        for (var i = 0; i < st.keys.length; i++) if (st.keys[i] === k) c++;
        return c >= 2;
    }

    function mv(f, t, p, c) { return { f: f, t: t, p: p, c: c, s: 0 }; }
    var PASS = { pass: true, f: -1, t: -1, p: '', c: '', s: 0 };

    // 의사 합법수 (자기 궁이 잡히는 수 포함). capsOnly = 잡는 수만
    function gen(st, capsOnly) {
        var b = st.b, us = st.turn, out = [], s, p, l, i, j, t, q, T, ray;
        for (s = 0; s < 90; s++) {
            p = b[s];
            if (!p || colorOf(p) !== us) continue;
            l = low(p);
            var r = (s / 9) | 0, f = s % 9;
            if (l === 'k' || l === 'a') {
                T = STEP4[s];
                for (i = 0; i < T.length; i++) {
                    t = T[i];
                    if (!inPalace((t / 9) | 0, t % 9)) continue;
                    q = b[t];
                    if (!q) { if (!capsOnly) out.push(mv(s, t, p, '')); }
                    else if (colorOf(q) !== us) out.push(mv(s, t, p, q));
                }
                T = DIAG[s];
                for (i = 0; i < T.length; i++) {
                    t = T[i]; q = b[t];
                    if (!q) { if (!capsOnly) out.push(mv(s, t, p, '')); }
                    else if (colorOf(q) !== us) out.push(mv(s, t, p, q));
                }
            } else if (l === 'r') {
                var rays = RAYS[s].concat(DIAGRAY[s]);
                for (i = 0; i < rays.length; i++) {
                    ray = rays[i];
                    for (j = 0; j < ray.length; j++) {
                        t = ray[j]; q = b[t];
                        if (!q) { if (!capsOnly) out.push(mv(s, t, p, '')); }
                        else { if (colorOf(q) !== us) out.push(mv(s, t, p, q)); break; }
                    }
                }
            } else if (l === 'c') {
                var crays = RAYS[s].concat(DIAGRAY[s]);
                for (i = 0; i < crays.length; i++) {
                    ray = crays[i];
                    var screen = false;
                    for (j = 0; j < ray.length; j++) {
                        t = ray[j]; q = b[t];
                        if (!screen) {
                            if (q) { if (low(q) === 'c') break; screen = true; }
                            continue;
                        }
                        if (!q) { if (!capsOnly) out.push(mv(s, t, p, '')); }
                        else { if (colorOf(q) !== us && low(q) !== 'c') out.push(mv(s, t, p, q)); break; }
                    }
                }
            } else if (l === 'h') {
                T = HORSE[s];
                for (i = 0; i < T.length; i++) {
                    if (b[T[i].b]) continue;
                    t = T[i].t; q = b[t];
                    if (!q) { if (!capsOnly) out.push(mv(s, t, p, '')); }
                    else if (colorOf(q) !== us) out.push(mv(s, t, p, q));
                }
            } else if (l === 'e') {
                T = ELE[s];
                for (i = 0; i < T.length; i++) {
                    if (b[T[i].b1] || b[T[i].b2]) continue;
                    t = T[i].t; q = b[t];
                    if (!q) { if (!capsOnly) out.push(mv(s, t, p, '')); }
                    else if (colorOf(q) !== us) out.push(mv(s, t, p, q));
                }
            } else if (l === 'p') {
                var dir = us === 'w' ? -1 : 1, cand = [];
                if (onBoard(r + dir, f)) cand.push(idx(r + dir, f));
                if (f > 0) cand.push(idx(r, f - 1));
                if (f < 8) cand.push(idx(r, f + 1));
                T = DIAG[s];
                for (i = 0; i < T.length; i++) if ((((T[i] / 9) | 0) - r) === dir) cand.push(T[i]);
                for (i = 0; i < cand.length; i++) {
                    t = cand[i]; q = b[t];
                    if (!q) { if (!capsOnly) out.push(mv(s, t, p, '')); }
                    else if (colorOf(q) !== us) out.push(mv(s, t, p, q));
                }
            }
        }
        return out;
    }

    // by 쪽 기물이 sq 를 잡을 수 있는지
    function attacked(b, sq, by) {
        var r = (sq / 9) | 0, f = sq % 9, i, j, t, q, ray;
        var R = by === 'w' ? 'R' : 'r', C = by === 'w' ? 'C' : 'c', Hh = by === 'w' ? 'H' : 'h', E = by === 'w' ? 'E' : 'e';
        var K = by === 'w' ? 'K' : 'k', A = by === 'w' ? 'A' : 'a', P = by === 'w' ? 'P' : 'p';
        var rays = RAYS[sq].concat(DIAGRAY[sq]);
        for (i = 0; i < rays.length; i++) {
            ray = rays[i];
            // 차
            for (j = 0; j < ray.length; j++) { q = b[ray[j]]; if (q) { if (q === R) return true; break; } }
            // 포: 첫 기물(포가 아닌 것)을 넘어 그다음 기물이 상대 포
            var screen = -1;
            for (j = 0; j < ray.length; j++) { if (b[ray[j]]) { screen = j; break; } }
            if (screen >= 0 && low(b[ray[screen]]) !== 'c' && !(b[sq] && low(b[sq]) === 'c')) {
                for (j = screen + 1; j < ray.length; j++) { q = b[ray[j]]; if (q) { if (q === C) return true; break; } }
            }
        }
        // 마 (거꾸로 찾기)
        var HM = [[-2, -1], [-2, 1], [2, -1], [2, 1], [-1, -2], [1, -2], [-1, 2], [1, 2]];
        for (i = 0; i < 8; i++) {
            var mr = r - HM[i][0], mf = f - HM[i][1];
            if (!onBoard(mr, mf) || b[idx(mr, mf)] !== Hh) continue;
            var blk = Math.abs(HM[i][0]) === 2 ? idx(mr + Math.sign(HM[i][0]), mf) : idx(mr, mf + Math.sign(HM[i][1]));
            if (!b[blk]) return true;
        }
        // 상
        var EM = [[-3, -2], [-3, 2], [3, -2], [3, 2], [-2, -3], [2, -3], [-2, 3], [2, 3]];
        for (i = 0; i < 8; i++) {
            var er = r - EM[i][0], ef = f - EM[i][1];
            if (!onBoard(er, ef) || b[idx(er, ef)] !== E) continue;
            var sr = Math.sign(EM[i][0]), sf = Math.sign(EM[i][1]), b1, b2;
            if (Math.abs(EM[i][0]) === 3) { b1 = idx(er + sr, ef); b2 = idx(er + 2 * sr, ef + sf); }
            else { b1 = idx(er, ef + sf); b2 = idx(er + sr, ef + 2 * sf); }
            if (!b[b1] && !b[b2]) return true;
        }
        // 졸/병
        var dir = by === 'w' ? -1 : 1; // by 쪽 졸이 나아가는 방향
        if (onBoard(r - dir, f) && b[idx(r - dir, f)] === P) return true;
        if (f > 0 && b[idx(r, f - 1)] === P) return true;
        if (f < 8 && b[idx(r, f + 1)] === P) return true;
        for (i = 0; i < DIAG[sq].length; i++) {
            t = DIAG[sq][i];
            if (b[t] === P && (r - ((t / 9) | 0)) === dir) return true;
        }
        // 궁·사 (궁성 안)
        if (inPalace(r, f)) {
            var near = STEP4[sq].concat(DIAG[sq]);
            for (i = 0; i < near.length; i++) {
                t = near[i];
                if (!inPalace((t / 9) | 0, t % 9)) continue;
                if (b[t] === K || b[t] === A) return true;
            }
        }
        return false;
    }

    function kingGone(st) { return st.b.indexOf('K') < 0 ? 'w' : st.b.indexOf('k') < 0 ? 'b' : ''; }
    function inCheck(st, c) {
        var k = st.b.indexOf(c === 'w' ? 'K' : 'k');
        if (k < 0) return false;
        return attacked(st.b, k, c === 'w' ? 'b' : 'w');
    }

    function make(st, m) {
        var u = { kw: st.kw, kb: st.kb };
        if (!m.pass) {
            st.b[m.t] = m.p; st.b[m.f] = '';
            if (m.p === 'K') st.kw = m.t; else if (m.p === 'k') st.kb = m.t;
        }
        st.turn = st.turn === 'w' ? 'b' : 'w';
        return u;
    }
    function unmake(st, m, u) {
        if (!m.pass) { st.b[m.f] = m.p; st.b[m.t] = m.c; }
        st.kw = u.kw; st.kb = u.kb;
        st.turn = st.turn === 'w' ? 'b' : 'w';
    }

    // 정식 합법수 (자기 궁이 잡히지 않는 수)
    function legal(st) {
        var us = st.turn, all = gen(st, false), out = [];
        for (var i = 0; i < all.length; i++) {
            var m = all[i], u = make(st, m);
            if (!inCheck(st, us)) out.push(m);
            unmake(st, m, u);
        }
        return out;
    }

    // 둘 수 있는 수 목록 (free = 실전 모드: 반칙수도 허용, 한수쉼 포함)
    function candidates(st, free) {
        var list = free ? gen(st, false) : legal(st);
        if (free || !inCheck(st, st.turn)) list = list.concat([PASS]);
        return list;
    }

    function sqName(s) { return FILES[s % 9] + ((s / 9) | 0); }
    function uci(m) { return m.pass ? '0000' : sqName(m.f) + sqName(m.t); }

    function bikjang(st) {
        var k = st.b.indexOf('K'), kk = st.b.indexOf('k');
        if (k < 0 || kk < 0 || (k % 9) !== (kk % 9)) return false;
        for (var s = kk + 9; s < k; s += 9) if (st.b[s]) return false;
        return true;
    }

    // opts: { free, setup: {w,b} }
    function replay(ucis, opts) {
        opts = opts || {};
        var su = opts.setup || {};
        var st = initial(su.w, su.b);
        ucis = ucis || [];
        for (var i = 0; i < ucis.length; i++) {
            if (kingGone(st)) { st.bad = i; break; }
            var list = candidates(st, opts.free), m = null;
            for (var j = 0; j < list.length; j++) if (uci(list[j]) === ucis[i]) { m = list[j]; break; }
            if (!m) { st.bad = i; break; }
            if (m.pass) m = { pass: true, f: -1, t: -1, p: '', c: '', s: 0 };
            make(st, m);
            st.hist.push(m);
            st.sans.push(ucis[i]);
            st.keys.push(posKey(st));
        }
        return st;
    }

    // opts: { free, bikjang }
    function status(st, opts) {
        opts = opts || {};
        var gone = kingGone(st);
        if (gone) return { over: true, reason: 'kingcapture', winner: gone === 'w' ? 'b' : 'w', check: false, moves: [] };
        var last = st.hist[st.hist.length - 1];
        if (opts.bikjang && last && !last.pass && bikjang(st)) return { over: true, reason: 'bikjang', winner: null, check: false, moves: [] };
        var chk = inCheck(st, st.turn), lg = legal(st);
        if (chk && !lg.length) return { over: true, reason: 'checkmate', winner: st.turn === 'w' ? 'b' : 'w', check: true, moves: [] };
        var moves = opts.free ? gen(st, false) : lg;
        var canPass = opts.free || !chk;
        // 반복수: 둘 수는 있지만 막아 둘 수 목록 (uci). 둘 곳이 반복수뿐이면 막지 않는다.
        var banned = {}, nBanned = 0;
        for (var i = 0; i < moves.length; i++) if (isRepeat(st, moves[i])) { banned[uci(moves[i])] = true; nBanned++; }
        if (canPass && isRepeat(st, PASS)) { banned['0000'] = true; nBanned++; }
        if (nBanned && nBanned >= moves.length + (canPass ? 1 : 0)) banned = {};
        return { over: false, check: chk, moves: moves, canPass: canPass, banned: banned };
    }

    // ---- AI ----
    function evaluate(st) {
        var b = st.b, score = 0;
        for (var s = 0; s < 90; s++) {
            var p = b[s];
            if (!p) continue;
            var l = low(p), white = p < 'a', r = (s / 9) | 0, f = s % 9;
            var v = VAL[l];
            var adv = white ? 9 - r : r; // 자기 진영 맨 끝줄 0 → 상대 끝 9
            if (l === 'p') {
                v += Math.max(0, adv - 3) * 12 - Math.abs(f - 4) * 2;
                if (inPalace(r, f) && adv >= 7) v += 25;
            } else if (l === 'h') v += 20 - (Math.abs(f - 4) + Math.abs(adv - 4)) * 4;
            else if (l === 'c') v += (adv >= 2 && adv <= 4 ? 15 : 0) - Math.abs(f - 4) * 2;
            else if (l === 'r') v += Math.min(adv, 6) * 3;
            else if (l === 'e') v += 10 - Math.abs(f - 4) * 2;
            if (white) score += v; else score -= v;
        }
        return st.turn === 'w' ? score : -score;
    }

    function orderMoves(list, killer) {
        for (var i = 0; i < list.length; i++) {
            var m = list[i], sc = 0;
            if (m.c) sc = 10000 + VAL[low(m.c)] * 10 - VAL[low(m.p)] / 10 + (low(m.c) === 'k' ? 100000 : 0);
            if (killer && killer.f === m.f && killer.t === m.t) sc += 5000;
            m.s = sc;
        }
        list.sort(function (a, b) { return b.s - a.s; });
    }

    var TIMEOUT = { timeout: true };

    function cloneSt(o) { return { b: o.b.slice(), turn: o.turn, kw: o.kw, kb: o.kb }; }


    // opts: { depth, time, noise, free, missKing, noQs: 잡기 계산 생략, randomMove: 아무 수나 둘 확률 }
    function think(orig, opts) {
        opts = opts || {};
        if (opts.free) {
            var pm = gen(orig, true);
            for (var pi = 0; pi < pm.length; pi++) {
                if (pm[pi].c === 'K' || pm[pi].c === 'k') {
                    if (!(opts.missKing && Math.random() < opts.missKing)) return pm[pi];
                    break;
                }
            }
        }
        if (opts.advanced) return thinkAdv(orig, opts);
        var st = cloneSt(orig);
        var root = legal(st);
        // 반복수는 두지 않는다 (둘 곳이 반복수뿐이면 그대로)
        var noRep = root.filter(function (m) { return !isRepeat(orig, m); });
        if (noRep.length) root = noRep;
        if (!root.length) return PASS;
        if (root.length === 1) return root[0];
        var maxDepth = opts.depth || 3, timeMs = opts.time || 1000, noise = opts.noise || 0;
        var deadline = Date.now() + timeMs, nodes = 0, timed = false, killers = [];
        var INF = 1e9, MATE = 100000;
        var noiseArr = root.map(function () { return noise ? Math.round((Math.random() * 2 - 1) * noise) : 0; });

        function tick() { nodes++; if (timed && (nodes & 1023) === 0 && Date.now() > deadline) throw TIMEOUT; }

        function qs(alpha, beta, ply) {
            tick();
            var stand = evaluate(st);
            if (stand >= beta) return stand;
            if (stand > alpha) alpha = stand;
            if (ply > 24) return stand;
            var list = gen(st, true), side = st.turn;
            orderMoves(list, null);
            for (var i = 0; i < list.length; i++) {
                var m = list[i];
                if (low(m.c) === 'k') return MATE - ply; // 궁을 잡을 수 있으면 끝
                var u = make(st, m);
                if (inCheck(st, side)) { unmake(st, m, u); continue; }
                var sc = -qs(-beta, -alpha, ply + 1);
                unmake(st, m, u);
                if (sc >= beta) return sc;
                if (sc > alpha) alpha = sc;
            }
            return alpha;
        }

        function ab(depth, alpha, beta, ply) {
            var side = st.turn, chk = inCheck(st, side);
            if (chk && ply < maxDepth * 2 + 2) depth++;
            if (depth <= 0) return opts.noQs ? evaluate(st) : qs(alpha, beta, ply);
            tick();
            var list = gen(st, false);
            orderMoves(list, killers[ply]);
            var any = false, best = -INF;
            for (var i = 0; i < list.length; i++) {
                var m = list[i], u = make(st, m);
                if (inCheck(st, side)) { unmake(st, m, u); continue; }
                any = true;
                var sc = -ab(depth - 1, -beta, -alpha, ply + 1);
                unmake(st, m, u);
                if (sc > best) best = sc;
                if (sc > alpha) alpha = sc;
                if (alpha >= beta) { if (!m.c) killers[ply] = { f: m.f, t: m.t }; break; }
            }
            if (!any) return chk ? -MATE + ply : evaluate(st); // 둘 곳 없으면 한수쉼
            return best;
        }

        var order = root.slice(), bestMove = null;
        // 낮은 단계: 가끔 아무 수나 둔다 (사람처럼 실수)
        if (opts.randomMove && Math.random() < opts.randomMove) { bestMove = root[(Math.random() * root.length) | 0]; maxDepth = 0; }
        orderMoves(order, null);
        for (var d = 1; d <= maxDepth; d++) {
            timed = d > 1;
            var alpha = -INF, curBest = null, curScore = -INF, done = true;
            try {
                for (var i = 0; i < order.length; i++) {
                    var m = order[i], ix = root.indexOf(m), u = make(st, m);
                    var a = noise ? -INF : alpha;
                    var sc = -ab(d - 1, -INF, -a, 1);
                    unmake(st, m, u);
                    sc += noiseArr[ix];
                    m.v = sc;
                    if (sc > curScore) { curScore = sc; curBest = m; }
                    if (sc > alpha) alpha = sc;
                }
            } catch (e) {
                if (e !== TIMEOUT) throw e;
                done = false;
                st = cloneSt(orig); // 탐색이 끊긴 판은 버림
            }
            if (!done) { if (curBest && bestMove && curBest !== bestMove) bestMove = curBest; break; }
            bestMove = curBest;
            opts._depth = d;
            order.sort(function (x, y) { return y.v - x.v; });
            if (curScore > MATE - 1000) break;
            if (Date.now() > deadline) break;
        }
        var res = bestMove || root[0];
        var olm = legal(orig);
        for (var k = 0; k < olm.length; k++) if (olm[k].f === res.f && olm[k].t === res.t) return olm[k];
        return olm[0] || PASS;
    }


    // ===== 초고수: 강화된 탐색 =====
    // 변환표(이미 계산한 국면 기억), 널무브(한수 쉼으로 가망 없는 가지 빨리 버리기), 늦은 수 줄여 읽기(LMR), PVS, 히스토리 수 정렬
    var ZH = [], ZL = [], ZSIDE_H = 0x5bd1e995 | 0, ZSIDE_L = 0x1b873593 | 0;
    var PIDX = { K: 0, A: 1, R: 2, C: 3, H: 4, E: 5, P: 6, k: 7, a: 8, r: 9, c: 10, h: 11, e: 12, p: 13 };
    (function () {
        var x = 0x9e3779b9 | 0;
        function rnd() { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return x | 0; }
        for (var i = 0; i < 14 * 90; i++) { ZH.push(rnd()); ZL.push(rnd()); }
    })();
    var TBITS = 19, TSIZE = 1 << TBITS, TMASK = TSIZE - 1;
    var ttHi = null, ttLo, ttD, ttS, ttF, ttM;
    function hashOf(st, out) {
        var hi = 0, lo = 0, b = st.b;
        for (var s = 0; s < 90; s++) { var p = b[s]; if (p) { var k = PIDX[p] * 90 + s; hi ^= ZH[k]; lo ^= ZL[k]; } }
        if (st.turn === 'b') { hi ^= ZSIDE_H; lo ^= ZSIDE_L; }
        out[0] = hi; out[1] = lo;
    }
    function mcode(m) { return m.f | (m.t << 7); }

    function thinkAdv(orig, opts) {
        var st = cloneSt(orig);
        var root = legal(st);
        var noRep = root.filter(function (m) { return !isRepeat(orig, m); });
        if (noRep.length) root = noRep;
        if (!root.length) return PASS;
        if (root.length === 1) return root[0];
        if (!ttHi) { ttHi = new Int32Array(TSIZE); ttLo = new Int32Array(TSIZE); ttD = new Int8Array(TSIZE); ttS = new Int32Array(TSIZE); ttF = new Int8Array(TSIZE); ttM = new Int32Array(TSIZE); }
        ttD.fill(-1);
        var deadline = Date.now() + (opts.time || 3000), maxDepth = opts.depth || 30, nodes = 0, timed = false;
        var hist = new Int32Array(90 * 90), killers = [], pathH = [], pathL = [];
        var INF = 1e9, MATE = 100000, hb = [0, 0];
        function tick() { nodes++; if (timed && (nodes & 1023) === 0 && Date.now() > deadline) throw TIMEOUT; }
        function qs(alpha, beta, ply) {
            tick();
            var stand = evaluate(st);
            if (stand >= beta) return stand;
            if (stand > alpha) alpha = stand;
            if (ply > 40) return stand;
            var list = gen(st, true), side = st.turn;
            orderMoves(list, null);
            for (var i = 0; i < list.length; i++) {
                var m = list[i];
                if (low(m.c) === 'k') return MATE - ply;
                var u = make(st, m);
                if (inCheck(st, side)) { unmake(st, m, u); continue; }
                var sc = -qs(-beta, -alpha, ply + 1);
                unmake(st, m, u);
                if (sc >= beta) return sc;
                if (sc > alpha) alpha = sc;
            }
            return alpha;
        }
        function ab(depth, alpha, beta, ply, allowNull) {
            var side = st.turn, chk = inCheck(st, side);
            if (chk && ply < 40) depth++;
            if (depth <= 0) return qs(alpha, beta, ply);
            tick();
            hashOf(st, hb);
            var hi = hb[0], lo = hb[1];
            for (var j = ply - 2; j >= 0; j -= 2) if (pathH[j] === hi && pathL[j] === lo) return 0;
            pathH[ply] = hi; pathL[ply] = lo;
            var ix = lo & TMASK, ttMove = -1;
            if (ttHi[ix] === hi && ttLo[ix] === lo && ttD[ix] >= 0) {
                ttMove = ttM[ix];
                if (ttD[ix] >= depth) {
                    var ts = ttS[ix], tf = ttF[ix];
                    if (tf === 0) return ts;
                    if (tf === 1 && ts >= beta) return ts;
                    if (tf === 2 && ts <= alpha) return ts;
                }
            }
            if (allowNull && !chk && depth >= 3 && beta < MATE - 1000 && evaluate(st) >= beta) {
                st.turn = side === 'w' ? 'b' : 'w';
                var ns = -ab(depth - 3, -beta, -beta + 1, ply + 1, false);
                st.turn = side;
                if (ns >= beta) return beta;
            }
            var list = gen(st, false), k = killers[ply], i, m;
            for (i = 0; i < list.length; i++) {
                m = list[i];
                var c = mcode(m), sc0;
                if (c === ttMove) sc0 = 1e7;
                else if (m.c) sc0 = 1e6 + VAL[low(m.c)] * 10 - VAL[low(m.p)] / 10 + (low(m.c) === 'k' ? 1e6 : 0);
                else if (k === c) sc0 = 8e5;
                else sc0 = hist[m.f * 90 + m.t];
                m.s = sc0;
            }
            list.sort(function (a, b) { return b.s - a.s; });
            var a0 = alpha, best = -INF, bestCode = -1, cnt = 0;
            for (i = 0; i < list.length; i++) {
                m = list[i];
                var u = make(st, m);
                if (inCheck(st, side)) { unmake(st, m, u); continue; }
                cnt++;
                var sc;
                if (cnt === 1) sc = -ab(depth - 1, -beta, -alpha, ply + 1, true);
                else {
                    var r = 0;
                    if (depth >= 3 && cnt > 3 && !m.c && !chk) r = cnt > 8 ? 2 : 1;
                    sc = -ab(depth - 1 - r, -alpha - 1, -alpha, ply + 1, true);
                    if (sc > alpha && r > 0) sc = -ab(depth - 1, -alpha - 1, -alpha, ply + 1, true);
                    if (sc > alpha && sc < beta) sc = -ab(depth - 1, -beta, -alpha, ply + 1, true);
                }
                unmake(st, m, u);
                if (sc > best) { best = sc; bestCode = mcode(m); }
                if (sc > alpha) alpha = sc;
                if (alpha >= beta) {
                    if (!m.c) { killers[ply] = mcode(m); hist[m.f * 90 + m.t] += depth * depth; }
                    break;
                }
            }
            if (!cnt) return chk ? -MATE + ply : evaluate(st); // 둘 곳 없으면 한수 쉼
            ttHi[ix] = hi; ttLo[ix] = lo; ttD[ix] = Math.min(depth, 120); ttS[ix] = best; ttM[ix] = bestCode;
            ttF[ix] = best <= a0 ? 2 : (best >= beta ? 1 : 0);
            return best;
        }
        var order = root.slice(), bestMove = null;
        orderMoves(order, null);
        for (var d = 1; d <= maxDepth; d++) {
            timed = d > 1;
            var alpha = -INF, curBest = null, done = true;
            try {
                for (var i = 0; i < order.length; i++) {
                    var m = order[i], u = make(st, m), sc;
                    pathH.length = 0; pathL.length = 0;
                    if (i === 0) sc = -ab(d - 1, -INF, INF, 1, true);
                    else {
                        sc = -ab(d - 1, -alpha - 1, -alpha, 1, true);
                        if (sc > alpha) sc = -ab(d - 1, -INF, -alpha, 1, true);
                    }
                    unmake(st, m, u);
                    m.v = sc;
                    if (sc > alpha || !curBest) { alpha = sc; curBest = m; }
                }
            } catch (e) {
                if (e !== TIMEOUT) throw e;
                done = false;
                st = cloneSt(orig);
            }
            if (!done) { if (curBest && bestMove && curBest !== bestMove) bestMove = curBest; break; }
            bestMove = curBest;
            opts._depth = d;
            order.sort(function (x, y) { return (y === bestMove) - (x === bestMove) || y.v - x.v; });
            if (alpha > MATE - 1000) break;
            if (Date.now() > deadline) break;
        }
        var res = bestMove || root[0], olm = legal(orig);
        for (var k2 = 0; k2 < olm.length; k2++) if (olm[k2].f === res.f && olm[k2].t === res.t) return olm[k2];
        return olm[0] || PASS;
    }

    return {
        SETUPS: SETUPS, VAL: VAL, initial: initial, replay: replay, status: status, legal: legal, gen: gen,
        candidates: candidates, uci: uci, sqName: sqName, think: think, colorOf: colorOf, inCheck: inCheck,
        make: make, unmake: unmake, attacked: attacked, inPalace: inPalace, bikjang: bikjang, isRepeat: isRepeat
    };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = JanggiCore;
