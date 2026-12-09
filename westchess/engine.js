// ===== 체스 엔진: 규칙 + 컴퓨터(AI) =====
// 화면(index.html)과 AI 작업자(ai-worker.js)가 함께 쓰는 파일입니다.
// 칸 번호: 0 = a8, 7 = h8, 56 = a1, 63 = h1 (위쪽이 흑 진영)
// 기물: 대문자 = 백(KQRBNP), 소문자 = 흑(kqrbnp), '' = 빈칸
var ChessCore = (function () {
    'use strict';
    var START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
    var FILES = 'abcdefgh';
    var VAL = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 0 };
    var PROMOS = ['q', 'r', 'b', 'n'];

    // ---- 미리 계산한 이동표 ----
    var KN_T = [], KG_T = [], RAYS = [];
    var DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [-1, 1], [1, -1], [1, 1]]; // 0~3 직선, 4~7 대각선
    var KN_D = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
    (function () {
        for (var s = 0; s < 64; s++) {
            var r = s >> 3, f = s & 7, i, d, rr, ff;
            KN_T[s] = []; KG_T[s] = []; RAYS[s] = [];
            for (i = 0; i < 8; i++) {
                d = KN_D[i]; rr = r + d[0]; ff = f + d[1];
                if (rr >= 0 && rr < 8 && ff >= 0 && ff < 8) KN_T[s].push(rr * 8 + ff);
            }
            for (i = 0; i < 8; i++) {
                d = DIRS[i]; rr = r + d[0]; ff = f + d[1];
                if (rr >= 0 && rr < 8 && ff >= 0 && ff < 8) KG_T[s].push(rr * 8 + ff);
                var ray = [];
                while (rr >= 0 && rr < 8 && ff >= 0 && ff < 8) { ray.push(rr * 8 + ff); rr += d[0]; ff += d[1]; }
                RAYS[s].push(ray);
            }
        }
    })();

    // 캐슬링 권리 비트: 1=백 킹사이드, 2=백 퀸사이드, 4=흑 킹사이드, 8=흑 퀸사이드
    var CR_MASK = [];
    for (var _i = 0; _i < 64; _i++) CR_MASK.push(15);
    CR_MASK[60] = 12; CR_MASK[63] = 14; CR_MASK[56] = 13;
    CR_MASK[4] = 3; CR_MASK[7] = 11; CR_MASK[0] = 7;

    function colorOf(p) { return p === '' ? '' : (p < 'a' ? 'w' : 'b'); }
    function sqName(s) { return FILES[s & 7] + (8 - (s >> 3)); }
    function sqIdx(n) { return (8 - (+n[1])) * 8 + FILES.indexOf(n[0]); }
    function mv(f, t, p, c, pr, fl) { return { f: f, t: t, p: p, c: c, pr: pr, fl: fl, s: 0 }; }

    function fromFen(fen) {
        var parts = String(fen || START).trim().split(/\s+/);
        var b = [], i;
        for (i = 0; i < 64; i++) b.push('');
        var s = 0, rows = parts[0];
        for (i = 0; i < rows.length; i++) {
            var ch = rows[i];
            if (ch === '/') continue;
            if (ch >= '1' && ch <= '8') s += +ch; else b[s++] = ch;
        }
        var st = { b: b, turn: parts[1] === 'b' ? 'b' : 'w', castle: 0, ep: -1, half: +(parts[4] || 0), full: +(parts[5] || 1), kw: b.indexOf('K'), kb: b.indexOf('k'), keys: [], hist: [], sans: [] };
        var c = parts[2] || '-';
        if (c.indexOf('K') >= 0) st.castle |= 1;
        if (c.indexOf('Q') >= 0) st.castle |= 2;
        if (c.indexOf('k') >= 0) st.castle |= 4;
        if (c.indexOf('q') >= 0) st.castle |= 8;
        if (parts[3] && parts[3] !== '-') st.ep = sqIdx(parts[3]);
        st.keys.push(posKey(st));
        return st;
    }

    // 동형 반복 판정용 위치 키 (앙파상은 실제로 잡을 수 있을 때만 포함)
    function posKey(st) {
        var ep = -1;
        if (st.ep >= 0) {
            var pawn = st.turn === 'w' ? 'P' : 'p';
            var base = st.ep + (st.turn === 'w' ? 8 : -8), f = st.ep & 7;
            if ((f > 0 && st.b[base - 1] === pawn) || (f < 7 && st.b[base + 1] === pawn)) ep = st.ep;
        }
        return st.b.join(',') + st.turn + st.castle + '/' + ep;
    }

    function attacked(b, sq, by) {
        var r = sq >> 3, f = sq & 7, i, j, t, p, T, ray;
        if (by === 'w') {
            if (r < 7) { if (f > 0 && b[sq + 7] === 'P') return true; if (f < 7 && b[sq + 9] === 'P') return true; }
        } else {
            if (r > 0) { if (f > 0 && b[sq - 9] === 'p') return true; if (f < 7 && b[sq - 7] === 'p') return true; }
        }
        var N = by === 'w' ? 'N' : 'n', K = by === 'w' ? 'K' : 'k', Q = by === 'w' ? 'Q' : 'q', R = by === 'w' ? 'R' : 'r', B = by === 'w' ? 'B' : 'b';
        T = KN_T[sq]; for (i = 0; i < T.length; i++) if (b[T[i]] === N) return true;
        T = KG_T[sq]; for (i = 0; i < T.length; i++) if (b[T[i]] === K) return true;
        for (i = 0; i < 4; i++) {
            ray = RAYS[sq][i];
            for (j = 0; j < ray.length; j++) { p = b[ray[j]]; if (p) { if (p === R || p === Q) return true; break; } }
        }
        for (i = 4; i < 8; i++) {
            ray = RAYS[sq][i];
            for (j = 0; j < ray.length; j++) { p = b[ray[j]]; if (p) { if (p === B || p === Q) return true; break; } }
        }
        return false;
    }

    function inCheck(st, c) { return attacked(st.b, c === 'w' ? st.kw : st.kb, c === 'w' ? 'b' : 'w'); }

    // 의사 합법수 생성 (자기 킹이 체크에 걸리는 수 포함). capsOnly = 잡기·승격만
    // free = 실전 모드: 캐슬링도 지나가는 칸이 공격받는지 따지지 않는다 (반칙이면 상대가 킹을 잡으면 됨)
    function gen(st, capsOnly, free) {
        var b = st.b, us = st.turn, white = us === 'w', out = [], s, p, t, q, i, j, k, T, ray;
        var them = white ? 'b' : 'w';
        for (s = 0; s < 64; s++) {
            p = b[s];
            if (!p || colorOf(p) !== us) continue;
            var lp = p.toLowerCase();
            if (lp === 'p') {
                var dir = white ? -8 : 8, r = s >> 3, f = s & 7, startR = white ? 6 : 1, promoR = white ? 0 : 7;
                t = s + dir;
                var tr = t >> 3;
                if (b[t] === '') {
                    if (tr === promoR) { for (k = 0; k < 4; k++) out.push(mv(s, t, p, '', PROMOS[k], '')); }
                    else if (!capsOnly) {
                        out.push(mv(s, t, p, '', '', ''));
                        if (r === startR && b[t + dir] === '') out.push(mv(s, t + dir, p, '', '', '2'));
                    }
                }
                for (j = -1; j <= 1; j += 2) {
                    var ff = f + j;
                    if (ff < 0 || ff > 7) continue;
                    var tt = t + j;
                    q = b[tt];
                    if (q && colorOf(q) === them) {
                        if (tr === promoR) { for (k = 0; k < 4; k++) out.push(mv(s, tt, p, q, PROMOS[k], '')); }
                        else out.push(mv(s, tt, p, q, '', ''));
                    } else if (tt === st.ep && q === '') {
                        out.push(mv(s, tt, p, white ? 'p' : 'P', '', 'ep'));
                    }
                }
            } else if (lp === 'n' || lp === 'k') {
                T = lp === 'n' ? KN_T[s] : KG_T[s];
                for (i = 0; i < T.length; i++) {
                    t = T[i]; q = b[t];
                    if (q === '') { if (!capsOnly) out.push(mv(s, t, p, '', '', '')); }
                    else if (colorOf(q) === them) out.push(mv(s, t, p, q, '', ''));
                }
                if (lp === 'k' && !capsOnly) {
                    var sa = function (sq, by) { return !free && attacked(b, sq, by); };
                    if (white && s === 60) {
                        if ((st.castle & 1) && b[61] === '' && b[62] === '' && b[63] === 'R' && !sa(60, 'b') && !sa(61, 'b') && !sa(62, 'b')) out.push(mv(60, 62, 'K', '', '', 'k'));
                        if ((st.castle & 2) && b[59] === '' && b[58] === '' && b[57] === '' && b[56] === 'R' && !sa(60, 'b') && !sa(59, 'b') && !sa(58, 'b')) out.push(mv(60, 58, 'K', '', '', 'q'));
                    } else if (!white && s === 4) {
                        if ((st.castle & 4) && b[5] === '' && b[6] === '' && b[7] === 'r' && !sa(4, 'w') && !sa(5, 'w') && !sa(6, 'w')) out.push(mv(4, 6, 'k', '', '', 'k'));
                        if ((st.castle & 8) && b[3] === '' && b[2] === '' && b[1] === '' && b[0] === 'r' && !sa(4, 'w') && !sa(3, 'w') && !sa(2, 'w')) out.push(mv(4, 2, 'k', '', '', 'q'));
                    }
                }
            } else {
                var d0 = lp === 'b' ? 4 : 0, d1 = lp === 'r' ? 4 : 8;
                for (i = d0; i < d1; i++) {
                    ray = RAYS[s][i];
                    for (j = 0; j < ray.length; j++) {
                        t = ray[j]; q = b[t];
                        if (q === '') { if (!capsOnly) out.push(mv(s, t, p, '', '', '')); }
                        else { if (colorOf(q) === them) out.push(mv(s, t, p, q, '', '')); break; }
                    }
                }
            }
        }
        return out;
    }

    function make(st, m) {
        var b = st.b, u = { castle: st.castle, ep: st.ep, half: st.half, kw: st.kw, kb: st.kb };
        var white = m.p < 'a';
        b[m.f] = '';
        b[m.t] = m.pr ? (white ? m.pr.toUpperCase() : m.pr) : m.p;
        if (m.fl === 'ep') b[m.t + (white ? 8 : -8)] = '';
        else if (m.fl === 'k') { b[m.t - 1] = b[m.t + 1]; b[m.t + 1] = ''; }
        else if (m.fl === 'q') { b[m.t + 1] = b[m.t - 2]; b[m.t - 2] = ''; }
        if (m.p === 'K') st.kw = m.t; else if (m.p === 'k') st.kb = m.t;
        st.castle &= CR_MASK[m.f] & CR_MASK[m.t];
        st.ep = m.fl === '2' ? (m.f + m.t) >> 1 : -1;
        st.half = (m.p === 'P' || m.p === 'p' || m.c) ? 0 : st.half + 1;
        if (!white) st.full++;
        st.turn = white ? 'b' : 'w';
        return u;
    }

    function unmake(st, m, u) {
        var b = st.b, white = m.p < 'a';
        b[m.f] = m.p;
        if (m.fl === 'ep') { b[m.t] = ''; b[m.t + (white ? 8 : -8)] = m.c; }
        else b[m.t] = m.c;
        if (m.fl === 'k') { b[m.t + 1] = b[m.t - 1]; b[m.t - 1] = ''; }
        else if (m.fl === 'q') { b[m.t - 2] = b[m.t + 1]; b[m.t + 1] = ''; }
        st.castle = u.castle; st.ep = u.ep; st.half = u.half; st.kw = u.kw; st.kb = u.kb;
        if (!white) st.full--;
        st.turn = white ? 'w' : 'b';
    }

    function legal(st) {
        var us = st.turn, all = gen(st, false), out = [];
        for (var i = 0; i < all.length; i++) {
            var m = all[i], u = make(st, m);
            if (!inCheck(st, us)) out.push(m);
            unmake(st, m, u);
        }
        return out;
    }

    function uci(m) { return sqName(m.f) + sqName(m.t) + (m.pr || ''); }

    function san(st, m, lm) {
        var s;
        if (m.fl === 'k') s = 'O-O';
        else if (m.fl === 'q') s = 'O-O-O';
        else {
            var lp = m.p.toLowerCase();
            if (lp === 'p') {
                s = m.c ? FILES[m.f & 7] + 'x' : '';
                s += sqName(m.t);
                if (m.pr) s += '=' + m.pr.toUpperCase();
            } else {
                s = lp.toUpperCase();
                var amb = (lm || legal(st)).filter(function (x) { return x.p === m.p && x.t === m.t && x.f !== m.f; });
                if (amb.length) {
                    var sameF = amb.some(function (x) { return (x.f & 7) === (m.f & 7); });
                    var sameR = amb.some(function (x) { return (x.f >> 3) === (m.f >> 3); });
                    if (!sameF) s += FILES[m.f & 7];
                    else if (!sameR) s += (8 - (m.f >> 3));
                    else s += sqName(m.f);
                }
                if (m.c) s += 'x';
                s += sqName(m.t);
            }
        }
        var u = make(st, m);
        var chk = inCheck(st, st.turn);
        var mate = chk && legal(st).length === 0;
        unmake(st, m, u);
        return s + (mate ? '#' : chk ? '+' : '');
    }

    function kingGone(st) { return st.b.indexOf('K') < 0 ? 'w' : st.b.indexOf('k') < 0 ? 'b' : ''; }

    // 수 목록(UCI 문자열 배열)을 처음부터 다시 둬서 현재 국면을 만든다.
    // free = 실전 모드 (자기 킹을 위험하게 두는 수도 허용)
    function replay(ucis, free) {
        var st = fromFen(START);
        ucis = ucis || [];
        for (var i = 0; i < ucis.length; i++) {
            if (kingGone(st)) { st.bad = i; break; }
            var lm = free ? gen(st, false, true) : legal(st), m = null;
            for (var j = 0; j < lm.length; j++) if (uci(lm[j]) === ucis[i]) { m = lm[j]; break; }
            if (!m) { st.bad = i; break; }
            st.sans.push(san(st, m, lm));
            make(st, m);
            st.keys.push(posKey(st));
            st.hist.push(m);
        }
        return st;
    }

    function insufficient(b) {
        var minors = [];
        for (var s = 0; s < 64; s++) {
            var p = b[s];
            if (!p || p === 'K' || p === 'k') continue;
            var l = p.toLowerCase();
            if (l === 'n' || l === 'b') minors.push({ l: l, sc: ((s >> 3) + (s & 7)) & 1 });
            else return false;
        }
        if (minors.length <= 1) return true;
        if (minors.every(function (x) { return x.l === 'b'; })) {
            return minors.every(function (x) { return x.sc === minors[0].sc; });
        }
        return false;
    }

    function status(st, free) {
        var gone = kingGone(st);
        if (gone) return { over: true, reason: 'kingcapture', winner: gone === 'w' ? 'b' : 'w', check: false, moves: [] };
        var lm = legal(st), chk = inCheck(st, st.turn);
        if (!lm.length) {
            if (chk) return { over: true, reason: 'checkmate', winner: st.turn === 'w' ? 'b' : 'w', check: true, moves: [] };
            return { over: true, reason: 'stalemate', winner: null, check: false, moves: [] };
        }
        if (insufficient(st.b)) return { over: true, reason: 'insufficient', winner: null, check: chk, moves: [] };
        if (st.half >= 100) return { over: true, reason: '50move', winner: null, check: chk, moves: [] };
        var k = st.keys[st.keys.length - 1], c = 0;
        for (var i = 0; i < st.keys.length; i++) if (st.keys[i] === k) c++;
        if (c >= 3) return { over: true, reason: 'repetition', winner: null, check: chk, moves: [] };
        return { over: false, check: chk, moves: free ? gen(st, false, true) : lm };
    }

    // ---- AI: 평가 함수 ----
    var PST = {
        p: [0, 0, 0, 0, 0, 0, 0, 0, 50, 50, 50, 50, 50, 50, 50, 50, 10, 10, 20, 30, 30, 20, 10, 10, 5, 5, 10, 25, 25, 10, 5, 5, 0, 0, 0, 20, 20, 0, 0, 0, 5, -5, -10, 0, 0, -10, -5, 5, 5, 10, 10, -20, -20, 10, 10, 5, 0, 0, 0, 0, 0, 0, 0, 0],
        n: [-50, -40, -30, -30, -30, -30, -40, -50, -40, -20, 0, 0, 0, 0, -20, -40, -30, 0, 10, 15, 15, 10, 0, -30, -30, 5, 15, 20, 20, 15, 5, -30, -30, 0, 15, 20, 20, 15, 0, -30, -30, 5, 10, 15, 15, 10, 5, -30, -40, -20, 0, 5, 5, 0, -20, -40, -50, -40, -30, -30, -30, -30, -40, -50],
        b: [-20, -10, -10, -10, -10, -10, -10, -20, -10, 0, 0, 0, 0, 0, 0, -10, -10, 0, 5, 10, 10, 5, 0, -10, -10, 5, 5, 10, 10, 5, 5, -10, -10, 0, 10, 10, 10, 10, 0, -10, -10, 10, 10, 10, 10, 10, 10, -10, -10, 5, 0, 0, 0, 0, 5, -10, -20, -10, -10, -10, -10, -10, -10, -20],
        r: [0, 0, 0, 0, 0, 0, 0, 0, 5, 10, 10, 10, 10, 10, 10, 5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, -5, 0, 0, 0, 0, 0, 0, -5, 0, 0, 0, 5, 5, 0, 0, 0],
        q: [-20, -10, -10, -5, -5, -10, -10, -20, -10, 0, 0, 0, 0, 0, 0, -10, -10, 0, 5, 5, 5, 5, 0, -10, -5, 0, 5, 5, 5, 5, 0, -5, 0, 0, 5, 5, 5, 5, 0, -5, -10, 5, 5, 5, 5, 5, 0, -10, -10, 0, 5, 0, 0, 0, 0, -10, -20, -10, -10, -5, -5, -10, -10, -20],
        k: [-30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30, -30, -40, -40, -50, -50, -40, -40, -30, -20, -30, -30, -40, -40, -30, -30, -20, -10, -20, -20, -20, -20, -20, -20, -10, 20, 20, 0, 0, 0, 0, 20, 20, 20, 30, 10, 0, 0, 10, 30, 20],
        ke: [-50, -40, -30, -20, -20, -30, -40, -50, -30, -20, -10, 0, 0, -10, -20, -30, -30, -10, 20, 30, 30, 20, -10, -30, -30, -10, 30, 40, 40, 30, -10, -30, -30, -10, 30, 40, 40, 30, -10, -30, -30, -10, 20, 30, 30, 20, -10, -30, -30, -30, 0, 0, 0, 0, -30, -30, -50, -30, -30, -30, -30, -30, -30, -50]
    };

    function evaluate(st) {
        var b = st.b, s, p, l, wNP = 0, bNP = 0, queens = 0, score = 0, wB = 0, bB = 0;
        for (s = 0; s < 64; s++) {
            p = b[s]; if (!p) continue;
            l = p.toLowerCase();
            if (l === 'q') queens++;
            if (l !== 'p' && l !== 'k') { if (p < 'a') wNP += VAL[l]; else bNP += VAL[l]; }
            if (l === 'b') { if (p < 'a') wB++; else bB++; }
        }
        var endgame = queens === 0 || (wNP <= 1300 && bNP <= 1300);
        for (s = 0; s < 64; s++) {
            p = b[s]; if (!p) continue;
            l = p.toLowerCase();
            var white = p < 'a', idx = white ? s : (s ^ 56);
            var tbl = l === 'k' ? (endgame ? PST.ke : PST.k) : PST[l];
            var v = VAL[l] + tbl[idx];
            if (white) score += v; else score -= v;
        }
        if (wB >= 2) score += 30;
        if (bB >= 2) score -= 30;
        // 이기고 있는 엔드게임: 상대 킹을 구석으로 몰고 내 킹을 가까이 (메이트 마무리용)
        if (endgame && Math.abs(score) > 250) {
            var loserK = score > 0 ? st.kb : st.kw, winK = score > 0 ? st.kw : st.kb;
            var lr = loserK >> 3, lf = loserK & 7;
            var cd = Math.max(3 - lr, lr - 4) + Math.max(3 - lf, lf - 4);
            var kd = Math.abs(lr - (winK >> 3)) + Math.abs(lf - (winK & 7));
            var bonus = cd * 10 + (14 - kd) * 4;
            score += score > 0 ? bonus : -bonus;
        }
        return st.turn === 'w' ? score : -score;
    }

    function orderMoves(list, killer, first) {
        for (var i = 0; i < list.length; i++) {
            var m = list[i], sc = 0;
            if (m.c) sc = 10000 + VAL[m.c.toLowerCase()] * 10 - (m.p === 'K' || m.p === 'k' ? 50 : VAL[m.p.toLowerCase()] / 10);
            if (m.pr) sc += m.pr === 'q' ? 9000 : 100;
            if (killer && killer.f === m.f && killer.t === m.t) sc += 5000;
            if (first && first.f === m.f && first.t === m.t && first.pr === m.pr) sc += 100000;
            m.s = sc;
        }
        list.sort(function (a, b) { return b.s - a.s; });
    }

    var TIMEOUT = { timeout: true };

    // opts: { depth: 최대 깊이, time: 제한(ms), noise: 무작위성(점수, 100 = 폰 1개), noQs: 잡기 계산 생략, randomMove: 아무 수나 둘 확률, free, missKing }
    function think(orig, opts) {
        opts = opts || {};
        // 실전 모드: 상대가 킹을 잡히는 곳에 두었으면 바로 잡는다 (쉬움은 가끔 못 보고 지나감)
        if (opts.free) {
            var pm = gen(orig, false, true);
            for (var pi = 0; pi < pm.length; pi++) {
                if (pm[pi].c === 'K' || pm[pi].c === 'k') {
                    if (!(opts.missKing && Math.random() < opts.missKing)) return pm[pi];
                    break;
                }
            }
        }
        if (opts.advanced) return thinkAdv(orig, opts);
        // 시간 초과로 탐색이 중간에 끊기면 판이 어긋나므로 복사본에서 탐색한다.
        var st = { b: orig.b.slice(), turn: orig.turn, castle: orig.castle, ep: orig.ep, half: orig.half, full: orig.full, kw: orig.kw, kb: orig.kb, keys: orig.keys };
        var root = legal(st);
        if (!root.length) return null;
        if (root.length === 1) return root[0];
        var maxDepth = opts.depth || 3, timeMs = opts.time || 1000, noise = opts.noise || 0;
        var deadline = Date.now() + timeMs, nodes = 0, timed = false, killers = [];
        var INF = 1e9, MATE = 100000;

        var noiseArr = root.map(function () { return noise ? Math.round((Math.random() * 2 - 1) * noise) : 0; });
        var repArr = root.map(function (m) {
            var u = make(st, m), k = posKey(st), c = 0;
            unmake(st, m, u);
            for (var i = 0; i < st.keys.length; i++) if (st.keys[i] === k) c++;
            return c;
        });

        function tick() { nodes++; if (timed && (nodes & 1023) === 0 && Date.now() > deadline) throw TIMEOUT; }

        function qs(alpha, beta, ply) {
            tick();
            var stand = evaluate(st);
            if (stand >= beta) return stand;
            if (stand > alpha) alpha = stand;
            if (ply > 30) return stand;
            var list = gen(st, true), side = st.turn;
            orderMoves(list, null, null);
            for (var i = 0; i < list.length; i++) {
                var m = list[i], u = make(st, m);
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
            if (st.half >= 100) return 0;
            var list = gen(st, false);
            orderMoves(list, killers[ply], null);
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
            if (!any) return chk ? -MATE + ply : 0;
            return best;
        }

        var order = root.slice(), bestMove = null;
        // 낮은 단계: 가끔 아무 수나 둔다 (사람처럼 실수)
        if (opts.randomMove && Math.random() < opts.randomMove) { bestMove = root[(Math.random() * root.length) | 0]; maxDepth = 0; }
        orderMoves(order, null, null);
        for (var d = 1; d <= maxDepth; d++) {
            timed = d > 1;
            var alpha = -INF, curBest = null, curScore = -INF, done = true;
            try {
                for (var i = 0; i < order.length; i++) {
                    var m = order[i], idx = root.indexOf(m), u = make(st, m);
                    var a = noise ? -INF : alpha;
                    var sc = -ab(d - 1, -INF, -a, 1);
                    unmake(st, m, u);
                    if (repArr[idx] >= 2) sc = 0;
                    else if (repArr[idx] === 1 && sc > 0) sc -= 40;
                    sc += noiseArr[idx];
                    m.v = sc;
                    if (sc > curScore) { curScore = sc; curBest = m; }
                    if (sc > alpha) alpha = sc;
                }
            } catch (e) {
                if (e !== TIMEOUT) throw e;
                done = false;
            }
            if (!done) {
                // 시간 초과: 이번 깊이에서 이미 더 좋은 수를 찾았으면 그것을 쓴다.
                if (curBest && bestMove && curBest !== bestMove && curScore > bestMove.v) bestMove = curBest;
                break;
            }
            bestMove = curBest;
            opts._depth = d;
            order.sort(function (x, y) { return y.v - x.v; });
            if (curScore > MATE - 1000) break;
            if (Date.now() > deadline) break;
        }
        var res = bestMove || root[0];
        // 원래 판의 수 객체로 돌려준다.
        var olm = legal(orig);
        for (var k = 0; k < olm.length; k++) if (olm[k].f === res.f && olm[k].t === res.t && olm[k].pr === res.pr) return olm[k];
        return olm[0] || null;
    }


    // ===== 초고수: 강화된 탐색 =====
    // 같은 시간에 더 깊이 읽도록: 변환표(이미 계산한 국면 기억), 널무브(가망 없는 가지 빨리 버리기),
    // 늦은 수 줄여 읽기(LMR), PVS, 히스토리 수 정렬
    var ZH = [], ZL = [], ZSIDE_H = 0x5bd1e995 | 0, ZSIDE_L = 0x1b873593 | 0, ZC_H = [], ZC_L = [], ZE_H = [], ZE_L = [];
    var PIDX = { P: 0, N: 1, B: 2, R: 3, Q: 4, K: 5, p: 6, n: 7, b: 8, r: 9, q: 10, k: 11 };
    (function () {
        var x = 0x9e3779b9 | 0;
        function rnd() { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; return x | 0; }
        for (var i = 0; i < 12 * 64; i++) { ZH.push(rnd()); ZL.push(rnd()); }
        for (i = 0; i < 16; i++) { ZC_H.push(rnd()); ZC_L.push(rnd()); }
        for (i = 0; i < 8; i++) { ZE_H.push(rnd()); ZE_L.push(rnd()); }
    })();
    var TBITS = 19, TSIZE = 1 << TBITS, TMASK = TSIZE - 1;
    var ttHi = null, ttLo, ttD, ttS, ttF, ttM;
    function hashOf(st, out) {
        var hi = 0, lo = 0, b = st.b;
        for (var s = 0; s < 64; s++) { var p = b[s]; if (p) { var k = PIDX[p] * 64 + s; hi ^= ZH[k]; lo ^= ZL[k]; } }
        if (st.turn === 'b') { hi ^= ZSIDE_H; lo ^= ZSIDE_L; }
        hi ^= ZC_H[st.castle]; lo ^= ZC_L[st.castle];
        if (st.ep >= 0) { hi ^= ZE_H[st.ep & 7]; lo ^= ZE_L[st.ep & 7]; }
        out[0] = hi; out[1] = lo;
    }
    var PRCODE = { '': 0, q: 1, r: 2, b: 3, n: 4 };
    function mcode(m) { return m.f | (m.t << 6) | (PRCODE[m.pr || ''] << 12); }

    function thinkAdv(orig, opts) {
        var st = { b: orig.b.slice(), turn: orig.turn, castle: orig.castle, ep: orig.ep, half: orig.half, full: orig.full, kw: orig.kw, kb: orig.kb };
        var root = legal(st);
        if (!root.length) return null;
        if (root.length === 1) return root[0];
        if (!ttHi) { ttHi = new Int32Array(TSIZE); ttLo = new Int32Array(TSIZE); ttD = new Int8Array(TSIZE); ttS = new Int32Array(TSIZE); ttF = new Int8Array(TSIZE); ttM = new Int32Array(TSIZE); }
        ttD.fill(-1);
        var deadline = Date.now() + (opts.time || 3000), maxDepth = opts.depth || 30, nodes = 0, timed = false;
        var hist = new Int32Array(64 * 64), killers = [], pathH = [], pathL = [];
        var INF = 1e9, MATE = 100000, hb = [0, 0];
        function tick() { nodes++; if (timed && (nodes & 1023) === 0 && Date.now() > deadline) throw TIMEOUT; }
        function hasPieces(side) {
            var b = st.b, w = side === 'w';
            for (var s = 0; s < 64; s++) { var p = b[s]; if (p && (p < 'a') === w && p !== 'P' && p !== 'p' && p !== 'K' && p !== 'k') return true; }
            return false;
        }
        function qs(alpha, beta, ply) {
            tick();
            var stand = evaluate(st);
            if (stand >= beta) return stand;
            if (stand > alpha) alpha = stand;
            if (ply > 40) return stand;
            var list = gen(st, true), side = st.turn;
            orderMoves(list, null, null);
            for (var i = 0; i < list.length; i++) {
                var m = list[i], u = make(st, m);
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
            if (st.half >= 100) return 0;
            hashOf(st, hb);
            var hi = hb[0], lo = hb[1];
            for (var j = ply - 2; j >= 0; j -= 2) if (pathH[j] === hi && pathL[j] === lo) return 0; // 탐색 중 같은 국면 반복 = 무승부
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
            // 널무브: 한 수 쉬어도 여전히 충분히 좋으면 이 가지는 더 볼 필요 없음
            if (allowNull && !chk && depth >= 3 && beta < MATE - 1000 && hasPieces(side) && evaluate(st) >= beta) {
                var oep = st.ep;
                st.ep = -1; st.turn = side === 'w' ? 'b' : 'w';
                var ns = -ab(depth - 3, -beta, -beta + 1, ply + 1, false);
                st.turn = side; st.ep = oep;
                if (ns >= beta) return beta;
            }
            var list = gen(st, false), k = killers[ply], i, m;
            for (i = 0; i < list.length; i++) {
                m = list[i];
                var c = mcode(m), sc0 = 0;
                if (c === ttMove) sc0 = 1e7;
                else if (m.c) sc0 = 1e6 + VAL[m.c.toLowerCase()] * 10 - (m.p === 'K' || m.p === 'k' ? 50 : VAL[m.p.toLowerCase()] / 10);
                else if (m.pr) sc0 = 9e5;
                else if (k === c) sc0 = 8e5;
                else sc0 = hist[m.f * 64 + m.t];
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
                    if (depth >= 3 && cnt > 3 && !m.c && !m.pr && !chk) r = cnt > 8 ? 2 : 1;
                    sc = -ab(depth - 1 - r, -alpha - 1, -alpha, ply + 1, true);
                    if (sc > alpha && r > 0) sc = -ab(depth - 1, -alpha - 1, -alpha, ply + 1, true);
                    if (sc > alpha && sc < beta) sc = -ab(depth - 1, -beta, -alpha, ply + 1, true);
                }
                unmake(st, m, u);
                if (sc > best) { best = sc; bestCode = mcode(m); }
                if (sc > alpha) alpha = sc;
                if (alpha >= beta) {
                    if (!m.c) { killers[ply] = mcode(m); hist[m.f * 64 + m.t] += depth * depth; }
                    break;
                }
            }
            if (!cnt) return chk ? -MATE + ply : 0;
            ttHi[ix] = hi; ttLo[ix] = lo; ttD[ix] = Math.min(depth, 120); ttS[ix] = best; ttM[ix] = bestCode;
            ttF[ix] = best <= a0 ? 2 : (best >= beta ? 1 : 0);
            return best;
        }
        // 게임 기록상 반복(3회)이 되는 수는 무승부로 본다
        var repArr = root.map(function (m) {
            if (!orig.keys) return 0;
            var u = make(st, m), key = posKey(st), c = 0;
            unmake(st, m, u);
            for (var i = 0; i < orig.keys.length; i++) if (orig.keys[i] === key) c++;
            return c;
        });
        var order = root.slice(), bestMove = null;
        orderMoves(order, null, null);
        for (var d = 1; d <= maxDepth; d++) {
            timed = d > 1;
            var alpha = -INF, curBest = null, done = true;
            try {
                for (var i = 0; i < order.length; i++) {
                    var m = order[i], ix = root.indexOf(m), u = make(st, m), sc;
                    pathH.length = 0; pathL.length = 0;
                    if (i === 0) sc = -ab(d - 1, -INF, INF, 1, true);
                    else {
                        sc = -ab(d - 1, -alpha - 1, -alpha, 1, true);
                        if (sc > alpha) sc = -ab(d - 1, -INF, -alpha, 1, true);
                    }
                    unmake(st, m, u);
                    if (repArr[ix] >= 2) sc = 0; else if (repArr[ix] === 1 && sc > 0) sc -= 40;
                    m.v = sc;
                    if (sc > alpha || !curBest) { alpha = sc; curBest = m; }
                }
            } catch (e) {
                if (e !== TIMEOUT) throw e;
                done = false;
                st = { b: orig.b.slice(), turn: orig.turn, castle: orig.castle, ep: orig.ep, half: orig.half, full: orig.full, kw: orig.kw, kb: orig.kb };
            }
            if (!done) { if (curBest && bestMove && curBest !== bestMove) bestMove = curBest; break; }
            bestMove = curBest;
            opts._depth = d;
            order.sort(function (x, y) { return (y === bestMove) - (x === bestMove) || y.v - x.v; });
            if (alpha > MATE - 1000) break;
            if (Date.now() > deadline) break;
        }
        var res = bestMove || root[0], olm = legal(orig);
        for (var k2 = 0; k2 < olm.length; k2++) if (olm[k2].f === res.f && olm[k2].t === res.t && olm[k2].pr === res.pr) return olm[k2];
        return olm[0] || null;
    }

    return {
        START: START, fromFen: fromFen, replay: replay, legal: legal, status: status,
        uci: uci, san: san, think: think, sqName: sqName, colorOf: colorOf, inCheck: inCheck,
        make: make, unmake: unmake, VAL: VAL
    };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = ChessCore;
