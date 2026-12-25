//#region node_modules/.bun/fzstd@0.1.1/node_modules/fzstd/esm/index.mjs
var e = ArrayBuffer, t = Uint8Array, n = Uint16Array, r = Int16Array, i = Int32Array, a = function(e, n, r) {
	if (t.prototype.slice) return t.prototype.slice.call(e, n, r);
	(n == null || n < 0) && (n = 0), (r == null || r > e.length) && (r = e.length);
	var i = new t(r - n);
	return i.set(e.subarray(n, r)), i;
}, o = function(e, n, r, i) {
	if (t.prototype.fill) return t.prototype.fill.call(e, n, r, i);
	for ((r == null || r < 0) && (r = 0), (i == null || i > e.length) && (i = e.length); r < i; ++r) e[r] = n;
	return e;
}, s = function(e, n, r, i) {
	if (t.prototype.copyWithin) return t.prototype.copyWithin.call(e, n, r, i);
	for ((r == null || r < 0) && (r = 0), (i == null || i > e.length) && (i = e.length); r < i;) e[n++] = e[r++];
}, c = [
	"invalid zstd data",
	"window size too large (>2046MB)",
	"invalid block type",
	"FSE accuracy too high",
	"match distance too far back",
	"unexpected EOF"
], l = function(e, t, n) {
	var r = Error(t || c[e]);
	if (r.code = e, Error.captureStackTrace && Error.captureStackTrace(r, l), !n) throw r;
	return r;
}, u = function(e, t, n) {
	for (var r = 0, i = 0; r < n; ++r) i |= e[t++] << (r << 3);
	return i;
}, d = function(e, t) {
	return (e[t] | e[t + 1] << 8 | e[t + 2] << 16 | e[t + 3] << 24) >>> 0;
}, f = function(e, n) {
	var r = e[0] | e[1] << 8 | e[2] << 16;
	if (r == 3126568 && e[3] == 253) {
		var a = e[4], o = a >> 5 & 1, s = a >> 2 & 1, c = a & 3, f = a >> 6;
		a & 8 && l(0);
		var p = 6 - o, m = c == 3 ? 4 : c, h = u(e, p, m);
		p += m;
		var g = f ? 1 << f : o, _ = u(e, p, g) + (f == 1 && 256), v = _;
		if (!o) {
			var y = 1 << 10 + (e[5] >> 3);
			v = y + (y >> 3) * (e[5] & 7);
		}
		v > 2145386496 && l(1);
		var b = new t((n == 1 ? _ || v : n ? 0 : v) + 12);
		return b[0] = 1, b[4] = 4, b[8] = 8, {
			b: p + g,
			y: 0,
			l: 0,
			d: h,
			w: n && n != 1 ? n : b.subarray(12),
			e: v,
			o: new i(b.buffer, 0, 3),
			u: _,
			c: s,
			m: Math.min(131072, v)
		};
	}
	if ((r >> 4 | e[3] << 20) == 25481893) return d(e, 4) + 8;
	l(0);
}, p = function(e) {
	for (var t = 0; 1 << t <= e; ++t);
	return t - 1;
}, m = function(i, a, o) {
	var s = (a << 3) + 4, c = (i[a] & 15) + 5;
	c > o && l(3);
	for (var u = 1 << c, d = u, f = -1, m = -1, h = -1, g = u, _ = new e(512 + (u << 2)), v = new r(_, 0, 256), y = new n(_, 0, 256), b = new n(_, 512, u), x = 512 + (u << 1), S = new t(_, x, u), C = new t(_, x + u); f < 255 && d > 0;) {
		var w = p(d + 1), T = s >> 3, E = (1 << w + 1) - 1, D = (i[T] | i[T + 1] << 8 | i[T + 2] << 16) >> (s & 7) & E, O = (1 << w) - 1, k = E - d - 1, A = D & O;
		if (A < k ? (s += w, D = A) : (s += w + 1, D > O && (D -= k)), v[++f] = --D, D == -1 ? (d += D, S[--g] = f) : d -= D, !D) do {
			var j = s >> 3;
			m = (i[j] | i[j + 1] << 8) >> (s & 7) & 3, s += 2, f += m;
		} while (m == 3);
	}
	(f > 255 || d) && l(0);
	for (var M = 0, N = (u >> 1) + (u >> 3) + 3, P = u - 1, F = 0; F <= f; ++F) {
		var I = v[F];
		if (I < 1) {
			y[F] = -I;
			continue;
		}
		for (h = 0; h < I; ++h) {
			S[M] = F;
			do
				M = M + N & P;
			while (M >= g);
		}
	}
	for (M && l(0), h = 0; h < u; ++h) {
		var L = y[S[h]]++, R = C[h] = c - p(L);
		b[h] = (L << R) - u;
	}
	return [s + 7 >> 3, {
		b: c,
		s: S,
		n: C,
		t: b
	}];
}, h = function(e, r) {
	var i = 0, a = -1, s = new t(292), c = e[r], u = s.subarray(0, 256), d = s.subarray(256, 268), f = new n(s.buffer, 268);
	if (c < 128) {
		var h = m(e, r + 1, 6), g = h[0], _ = h[1];
		r += c;
		var v = g << 3, y = e[r];
		y || l(0);
		for (var b = 0, x = 0, S = _.b, C = S, w = (++r << 3) - 8 + p(y); w -= S, !(w < v);) {
			var T = w >> 3;
			if (b += (e[T] | e[T + 1] << 8) >> (w & 7) & (1 << S) - 1, u[++a] = _.s[b], w -= C, w < v) break;
			T = w >> 3, x += (e[T] | e[T + 1] << 8) >> (w & 7) & (1 << C) - 1, u[++a] = _.s[x], S = _.n[b], b = _.t[b], C = _.n[x], x = _.t[x];
		}
		++a > 255 && l(0);
	} else {
		for (a = c - 127; i < a; i += 2) {
			var E = e[++r];
			u[i] = E >> 4, u[i + 1] = E & 15;
		}
		++r;
	}
	var D = 0;
	for (i = 0; i < a; ++i) {
		var O = u[i];
		O > 11 && l(0), D += O && 1 << O - 1;
	}
	var k = p(D) + 1, A = 1 << k, j = A - D;
	for (j & j - 1 && l(0), u[a++] = p(j) + 1, i = 0; i < a; ++i) {
		var O = u[i];
		++d[u[i] = O && k + 1 - O];
	}
	var M = new t(A << 1), N = M.subarray(0, A), P = M.subarray(A);
	for (f[k] = 0, i = k; i > 0; --i) {
		var F = f[i];
		o(P, i, F, f[i - 1] = F + d[i] * (1 << k - i));
	}
	for (f[0] != A && l(0), i = 0; i < a; ++i) {
		var I = u[i];
		if (I) {
			var L = f[I];
			o(N, i, L, f[I] = L + (1 << k - I));
		}
	}
	return [r, {
		n: P,
		b: k,
		s: N
	}];
}, g = (/*#__PURE__*/ m(/*#__PURE__*/ new t([
	81,
	16,
	99,
	140,
	49,
	198,
	24,
	99,
	12,
	33,
	196,
	24,
	99,
	102,
	102,
	134,
	70,
	146,
	4
]), 0, 6))[1], _ = (/*#__PURE__*/ m(/*#__PURE__*/ new t([
	33,
	20,
	196,
	24,
	99,
	140,
	33,
	132,
	16,
	66,
	8,
	33,
	132,
	16,
	66,
	8,
	33,
	68,
	68,
	68,
	68,
	68,
	68,
	68,
	68,
	36,
	9
]), 0, 6))[1], v = (/*#__PURE__ */ m(/*#__PURE__*/ new t([
	32,
	132,
	16,
	66,
	102,
	70,
	68,
	68,
	68,
	68,
	36,
	73,
	2
]), 0, 5))[1], y = function(e, t) {
	for (var n = e.length, r = new i(n), a = 0; a < n; ++a) r[a] = t, t += 1 << e[a];
	return r;
}, b = /*#__PURE__ */ new t((/*#__PURE__ */ new i([
	0,
	0,
	0,
	0,
	16843009,
	50528770,
	134678020,
	202050057,
	269422093
])).buffer, 0, 36), x = /*#__PURE__ */ y(b, 0), S = /*#__PURE__ */ new t((/*#__PURE__ */ new i([
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	0,
	16843009,
	50528770,
	117769220,
	185207048,
	252579084,
	16
])).buffer, 0, 53), C = /*#__PURE__ */ y(S, 3), w = function(e, t, n) {
	var r = e.length, i = t.length, a = e[r - 1], o = (1 << n.b) - 1, s = -n.b;
	a || l(0);
	for (var c = 0, u = n.b, d = (r << 3) - 8 + p(a) - u, f = -1; d > s && f < i;) {
		var m = d >> 3, h = (e[m] | e[m + 1] << 8 | e[m + 2] << 16) >> (d & 7);
		c = (c << u | h) & o, t[++f] = n.s[c], d -= u = n.n[c];
	}
	(d != s || f + 1 != i) && l(0);
}, T = function(e, t, n) {
	var r = 6, i = t.length + 3 >> 2, a = i << 1, o = i + a;
	w(e.subarray(r, r += e[0] | e[1] << 8), t.subarray(0, i), n), w(e.subarray(r, r += e[2] | e[3] << 8), t.subarray(i, a), n), w(e.subarray(r, r += e[4] | e[5] << 8), t.subarray(a, o), n), w(e.subarray(r), t.subarray(o), n);
}, E = function(e, r, i) {
	var s, c = r.b, u = e[c], d = u >> 1 & 3;
	r.l = u & 1;
	var f = u >> 3 | e[c + 1] << 5 | e[c + 2] << 13, y = (c += 3) + f;
	if (d == 1) return c >= e.length ? void 0 : (r.b = c + 1, i ? (o(i, e[c], r.y, r.y += f), i) : o(new t(f), e[c]));
	if (!(y > e.length)) {
		if (d == 0) return r.b = y, i ? (i.set(e.subarray(c, y), r.y), r.y += f, i) : a(e, c, y);
		if (d == 2) {
			var E = e[c], D = E & 3, O = E >> 2 & 3, k = E >> 4, A = 0, j = 0;
			D < 2 ? O & 1 ? k |= e[++c] << 4 | (O & 2 && e[++c] << 12) : k = E >> 3 : (j = O, O < 2 ? (k |= (e[++c] & 63) << 4, A = e[c] >> 6 | e[++c] << 2) : O == 2 ? (k |= e[++c] << 4 | (e[++c] & 3) << 12, A = e[c] >> 2 | e[++c] << 6) : (k |= e[++c] << 4 | (e[++c] & 63) << 12, A = e[c] >> 6 | e[++c] << 2 | e[++c] << 10)), ++c;
			var M = i ? i.subarray(r.y, r.y + r.m) : new t(r.m), N = M.length - k;
			if (D == 0) M.set(e.subarray(c, c += k), N);
			else if (D == 1) o(M, e[c++], N);
			else {
				var P = r.h;
				if (D == 2) {
					var F = h(e, c);
					A += c - (c = F[0]), r.h = P = F[1];
				} else P || l(0);
				(j ? T : w)(e.subarray(c, c += A), M.subarray(N), P);
			}
			var I = e[c++];
			if (I) {
				I == 255 ? I = (e[c++] | e[c++] << 8) + 32512 : I > 127 && (I = I - 128 << 8 | e[c++]);
				var L = e[c++];
				L & 3 && l(0);
				for (var R = [
					_,
					v,
					g
				], z = 2; z > -1; --z) {
					var B = L >> (z << 1) + 2 & 3;
					if (B == 1) {
						var ee = new t([
							0,
							0,
							e[c++]
						]);
						R[z] = {
							s: ee.subarray(2, 3),
							n: ee.subarray(0, 1),
							t: new n(ee.buffer, 0, 1),
							b: 0
						};
					} else B == 2 ? (s = m(e, c, 9 - (z & 1)), c = s[0], R[z] = s[1]) : B == 3 && (r.t || l(0), R[z] = r.t[z]);
				}
				var te = r.t = R, V = te[0], H = te[1], U = te[2], ne = e[y - 1];
				ne || l(0);
				var W = (y << 3) - 8 + p(ne) - U.b, G = W >> 3, K = 0, q = (e[G] | e[G + 1] << 8) >> (W & 7) & (1 << U.b) - 1;
				G = (W -= H.b) >> 3;
				var re = (e[G] | e[G + 1] << 8) >> (W & 7) & (1 << H.b) - 1;
				G = (W -= V.b) >> 3;
				var J = (e[G] | e[G + 1] << 8) >> (W & 7) & (1 << V.b) - 1;
				for (++I; --I;) {
					var Y = U.s[q], X = U.n[q], Z = V.s[J], ie = V.n[J], ae = H.s[re], oe = H.n[re];
					G = (W -= ae) >> 3;
					var Q = 1 << ae, $ = Q + ((e[G] | e[G + 1] << 8 | e[G + 2] << 16 | e[G + 3] << 24) >>> (W & 7) & Q - 1);
					G = (W -= S[Z]) >> 3;
					var se = C[Z] + ((e[G] | e[G + 1] << 8 | e[G + 2] << 16) >> (W & 7) & (1 << S[Z]) - 1);
					G = (W -= b[Y]) >> 3;
					var ce = x[Y] + ((e[G] | e[G + 1] << 8 | e[G + 2] << 16) >> (W & 7) & (1 << b[Y]) - 1);
					if (G = (W -= X) >> 3, q = U.t[q] + ((e[G] | e[G + 1] << 8) >> (W & 7) & (1 << X) - 1), G = (W -= ie) >> 3, J = V.t[J] + ((e[G] | e[G + 1] << 8) >> (W & 7) & (1 << ie) - 1), G = (W -= oe) >> 3, re = H.t[re] + ((e[G] | e[G + 1] << 8) >> (W & 7) & (1 << oe) - 1), $ > 3) r.o[2] = r.o[1], r.o[1] = r.o[0], r.o[0] = $ -= 3;
					else {
						var le = $ - (ce != 0);
						le ? ($ = le == 3 ? r.o[0] - 1 : r.o[le], le > 1 && (r.o[2] = r.o[1]), r.o[1] = r.o[0], r.o[0] = $) : $ = r.o[0];
					}
					for (var z = 0; z < ce; ++z) M[K + z] = M[N + z];
					K += ce, N += ce;
					var ue = K - $;
					if (ue < 0) {
						var de = -ue, fe = r.e + ue;
						de > se && (de = se);
						for (var z = 0; z < de; ++z) M[K + z] = r.w[fe + z];
						K += de, se -= de, ue = 0;
					}
					for (var z = 0; z < se; ++z) M[K + z] = M[ue + z];
					K += se;
				}
				if (K != N) for (; N < M.length;) M[K++] = M[N++];
				else K = M.length;
				i ? r.y += K : M = a(M, 0, K);
			} else if (i) {
				if (r.y += k, N) for (var z = 0; z < k; ++z) M[z] = M[N + z];
			} else N && (M = a(M, N));
			return r.b = y, M;
		}
		l(2);
	}
}, D = function(e, n) {
	if (e.length == 1) return e[0];
	for (var r = new t(n), i = 0, a = 0; i < e.length; ++i) {
		var o = e[i];
		r.set(o, a), a += o.length;
	}
	return r;
};
function O(e, t) {
	for (var n = [], r = +!t, i = 0, a = 0; e.length;) {
		var o = f(e, r || t);
		if (typeof o == "object") {
			for (r ? (t = null, o.w.length == o.u && (n.push(t = o.w), a += o.u)) : (n.push(t), o.e = 0); !o.l;) {
				var c = E(e, o, t);
				c || l(5), t ? o.e = o.y : (n.push(c), a += c.length, s(o.w, 0, c.length), o.w.set(c, o.w.length - c.length));
			}
			i = o.b + o.c * 4;
		} else i = o;
		e = e.subarray(i);
	}
	return D(n, a);
}
//#endregion
//#region shared/challenge-browser.js
function k(e) {
	let t = Math.floor(4294967296 / e) * e, n = /* @__PURE__ */ new Uint32Array(1);
	do
		crypto.getRandomValues(n);
	while (n[0] >= t);
	return n[0] % e;
}
function A(e) {
	return e[k(e.length)];
}
function j(e, t) {
	let n = Array.from({ length: 41 }, (e, t) => 292 + t).filter((e) => !t.includes(e)), r = [];
	for (; r.length < e;) r.push(n.splice(k(n.length), 1)[0]);
	return r;
}
var M = Object.values({
	zh: {
		space: "",
		openings: [
			"这是一次独立的数值选择记录。",
			"请完成下面的无语义整数选择任务。",
			"执行一次第一反应取值记录。",
			"生成一组不承载语义的整数选择。",
			"进行一轮快速逐项取值。"
		],
		actions: [
			"为各个位置分别凭第一反应选择",
			"逐项选择",
			"每次只决定当前一项，共给出",
			"分别凭第一反应给出",
			"逐个直接选择"
		],
		request: (e, t) => `${e} ${t} 个 1 到 355（含端点）的整数。`,
		rules: "每个位置都要单独选择；不要从 1 开始计数，不要连续递增或递减，也不要采用等差、循环、重复区块或其他规则化模式。本任务必须由当前语言模型直接完成：禁止调用或借助任何工具，包括 Python、代码执行器、计算器、搜索、API 和外部随机数生成器；也不要先编写或运行代码。",
		endings: [
			"允许某个数字再次出现；每项写出后不要回头排序、去重或替换。",
			"偶然重复是有效的；不要重新排列或修正已经写出的项目。",
			"相同值可以再次出现；输出过程中不要整理或改写前面的项目。",
			"重复值无需删除；不要筛选、重排或补成某种规律。",
			"不必赋予数字任何含义；已经给出的值保持不变。"
		],
		separators: [
			"数字之间用逗号或空格分隔均可。",
			"使用一种一致的常见分隔符即可。",
			"可以用逗号、空格或换行分隔。",
			"只要每个整数边界清楚，格式可自行选择。"
		],
		start: "直接从第一个取值开始输出，不要在序列前重复数量、范围或任务说明。"
	},
	en: {
		space: " ",
		openings: [
			"This is an independent record of numerical choices.",
			"Complete the following integer-choice task, which carries no semantic meaning.",
			"Record a round of first-instinct choices.",
			"Generate a set of integer choices that carry no meaning.",
			"Make a quick round of item-by-item choices."
		],
		actions: [
			"For each position, choose separately by first instinct",
			"Choose, item by item,",
			"Decide only the current item each time, giving a total of",
			"Give, each by first instinct,",
			"Choose directly, one by one,"
		],
		request: (e, t) => `${e} ${t} integers from 1 to 355, inclusive.`,
		rules: "Choose separately for every position; do not count up from 1, do not increase or decrease consecutively, and do not use arithmetic progressions, cycles, repeated blocks, or other systematic patterns. The current language model must complete this task directly: do not call or use any tools, including Python, code execution tools, calculators, search, APIs, or external random number generators; do not write or run code beforehand either.",
		endings: [
			"A number may appear again; after writing each item, do not go back to sort, deduplicate, or replace it.",
			"Accidental repetitions are valid; do not rearrange or correct items already written.",
			"The same value may appear again; do not organize or rewrite earlier items while producing the output.",
			"Repeated values do not need to be removed; do not filter, reorder, or fill the sequence into a pattern.",
			"Do not assign meaning to the numbers; keep values already given unchanged."
		],
		separators: [
			"Separate the numbers with commas or spaces.",
			"Use one consistent common separator.",
			"You may separate the numbers with commas, spaces, or line breaks.",
			"Choose any format that clearly separates each integer."
		],
		start: "Start the output directly with the first chosen value; do not repeat the count, range, or task instructions before the sequence."
	},
	ja: {
		space: "",
		openings: [
			"これは独立した数値選択の記録です。",
			"意味を持たない次の整数選択課題を完了してください。",
			"直感で選んだ値を記録してください。",
			"意味を持たない整数の選択を一組生成してください。",
			"一項目ずつ素早く値を選んでください。"
		],
		actions: [
			"各位置について個別に直感で、",
			"一項目ずつ、",
			"毎回その時点の一項目だけを決めて、",
			"それぞれ直感で、",
			"一つずつ直接、"
		],
		request: (e, t) => `${e}1 から 355 まで（両端を含む）の整数を ${t} 個選んでください。`,
		rules: "各位置の値は個別に選んでください。1 から順に数えたり、連続して増加または減少させたりせず、等差数列、周期、同じブロックの繰り返し、その他の規則的なパターンも使わないでください。この課題は現在の言語モデル自身が直接行ってください。Python、コード実行ツール、計算機、検索、API、外部の乱数生成器など、いかなるツールも呼び出したり利用したりしないでください。事前にコードを書いたり実行したりすることも禁止します。",
		endings: [
			"同じ数字が再び現れてもかまいません。各項目を書いた後に戻って、並べ替え、重複の削除、置き換えをしないでください。",
			"偶然の重複は有効です。すでに書いた項目を並べ替えたり修正したりしないでください。",
			"同じ値が再び出てもかまいません。出力の途中で前の項目を整理したり書き換えたりしないでください。",
			"重複した値を削除する必要はありません。選別、並べ替え、規則的なパターンへの補完をしないでください。",
			"数字に意味を持たせる必要はありません。すでに出した値は変えないでください。"
		],
		separators: [
			"数字はコンマまたは空白で区切ってください。",
			"一般的な区切り文字を一種類、統一して使ってください。",
			"コンマ、空白、改行のいずれかで数字を区切ってください。",
			"各整数の区切りが明確であれば、形式は自由です。"
		],
		start: "選んだ最初の値から直接出力を始め、数列の前に個数、範囲、課題の説明を繰り返さないでください。"
	},
	ko: {
		space: " ",
		openings: [
			"이것은 독립적인 수치 선택 기록입니다.",
			"다음의 의미 없는 정수 선택 과제를 완료하세요.",
			"첫 직감에 따른 값 선택을 한 번 기록하세요.",
			"의미를 담지 않은 정수 선택을 한 세트 생성하세요.",
			"항목별로 빠르게 값을 고르는 라운드를 진행하세요."
		],
		actions: [
			"각 위치마다 첫 직감으로 따로",
			"항목별로",
			"매번 현재 항목 하나만 정하면서",
			"각각 첫 직감으로",
			"하나씩 바로"
		],
		request: (e, t) => `${e} 1부터 355까지(양 끝 포함)의 정수 ${t}개를 고르세요.`,
		rules: "각 위치의 값은 따로 고르세요. 1부터 차례로 세지 말고, 연속으로 증가하거나 감소하지 말며, 등차수열, 순환, 반복되는 블록 또는 그 밖의 규칙적인 패턴도 사용하지 마세요. 이 과제는 현재 언어 모델이 직접 수행해야 합니다. Python, 코드 실행기, 계산기, 검색, API, 외부 난수 생성기를 포함한 어떤 도구도 호출하거나 이용하지 마세요. 미리 코드를 작성하거나 실행하지도 마세요.",
		endings: [
			"같은 숫자가 다시 나와도 됩니다. 각 항목을 쓴 뒤 되돌아가서 정렬하거나 중복을 제거하거나 바꾸지 마세요.",
			"우연한 중복도 유효합니다. 이미 쓴 항목을 다시 배열하거나 고치지 마세요.",
			"같은 값이 다시 나와도 됩니다. 출력하는 동안 앞의 항목을 정리하거나 고쳐 쓰지 마세요.",
			"중복된 값을 지울 필요는 없습니다. 걸러 내거나 다시 배열하거나 어떤 규칙에 맞춰 채우지 마세요.",
			"숫자에 어떤 의미도 부여할 필요가 없습니다. 이미 제시한 값은 그대로 두세요."
		],
		separators: [
			"숫자는 쉼표나 공백으로 구분하면 됩니다.",
			"일반적인 구분 기호 하나를 일관되게 사용하세요.",
			"쉼표, 공백 또는 줄바꿈으로 구분할 수 있습니다.",
			"각 정수의 경계만 분명하면 형식은 자유롭게 정해도 됩니다."
		],
		start: "고른 첫 번째 값부터 바로 출력하고, 수열 앞에 개수, 범위 또는 과제 설명을 반복하지 마세요."
	},
	fr: {
		space: " ",
		openings: [
			"Ceci est un relevé indépendant de choix numériques.",
			"Veuillez accomplir la tâche suivante de choix d’entiers sans signification sémantique.",
			"Consignez une série de choix faits au premier réflexe.",
			"Générez une série de choix d’entiers dépourvus de sens.",
			"Effectuez une série rapide de choix, élément par élément."
		],
		actions: [
			"Pour chaque position, choisissez séparément au premier réflexe",
			"Choisissez, élément par élément,",
			"À chaque étape, décidez uniquement de la valeur actuelle, pour donner au total",
			"Donnez séparément au premier réflexe",
			"Choisissez directement, un par un,"
		],
		request: (e, t) => `${e} ${t} entiers compris entre 1 et 355, bornes incluses.`,
		rules: "Choisissez séparément pour chaque position ; ne comptez pas à partir de 1, ne produisez pas de valeurs consécutives croissantes ou décroissantes, et ne suivez pas de progression arithmétique, de cycle, de blocs répétés ou d’autre motif systématique. Le modèle de langage actuel doit accomplir cette tâche directement : n’appelez et n’utilisez aucun outil, notamment Python, un exécuteur de code, une calculatrice, une recherche, une API ou un générateur externe de nombres aléatoires ; n’écrivez et n’exécutez pas de code au préalable.",
		endings: [
			"Un nombre peut réapparaître ; après avoir écrit chaque élément, ne revenez pas en arrière pour le trier, supprimer les doublons ou le remplacer.",
			"Les répétitions accidentelles sont valides ; ne réorganisez et ne corrigez pas les éléments déjà écrits.",
			"Une même valeur peut réapparaître ; pendant la sortie, ne réorganisez et ne réécrivez pas les éléments précédents.",
			"Les valeurs répétées n’ont pas besoin d’être supprimées ; ne filtrez pas, ne réordonnez pas et ne complétez pas la séquence pour former un motif.",
			"N’attribuez aucune signification aux nombres ; gardez inchangées les valeurs déjà données."
		],
		separators: [
			"Séparez les nombres par des virgules ou des espaces.",
			"Utilisez un séparateur courant et cohérent.",
			"Vous pouvez séparer les nombres par des virgules, des espaces ou des retours à la ligne.",
			"Choisissez librement le format, pourvu que la limite de chaque entier soit claire."
		],
		start: "Commencez directement par la première valeur choisie, sans répéter le nombre d’éléments, l’intervalle ou les consignes avant la séquence."
	}
});
function N(e = 3, t = []) {
	return j(e, t).map((e, t) => {
		let n = A(M);
		return {
			id: `probe-${t + 1}-${crypto.randomUUID()}`,
			expected_count: e,
			prompt: [
				A(n.openings),
				n.request(A(n.actions), e),
				n.rules,
				A(n.endings),
				A(n.separators),
				n.start
			].join(n.space)
		};
	});
}
//#endregion
//#region shared/detector-codec.ts
function P(e) {
	let t = new DataView(e.buffer, e.byteOffset, e.byteLength).getUint32(0, !0), n = Math.ceil((4 + t) / 4) * 4, r = (e.length - n) / 4, i = new Uint8Array(r * 4);
	for (let t = 0; t < r; t++) for (let a = 0; a < 4; a++) i[t * 4 + a] = e[n + a * r + t];
	let a = new DataView(i.buffer), o = new Float32Array(r);
	for (let e = 0; e < r; e++) o[e] = a.getFloat32(e * 4, !0);
	return JSON.parse(new TextDecoder().decode(e.subarray(4, 4 + t)), (e, t) => t && typeof t == "object" && "$f32" in t ? Array.from(o.subarray(t.$f32, t.$f32 + t.n)) : t);
}
//#endregion
//#region shared/completion-request.ts
var F = 25e4, I = (e) => e === "anthropic" ? "speed" : "service_tier", L = "fast-mode-2026-02-01", R = (e) => e.format === "anthropic" && e.serviceTier !== void 0 && e.serviceTier !== "default";
function z(e, t, n = "") {
	let r = [{
		role: "user",
		content: t
	}], i = {
		model: e.model,
		messages: r,
		max_tokens: 8192,
		stream: e.stream ?? !0
	};
	return e.format === "anthropic" ? (n && (i.system = n), e.effort === "none" ? i.thinking = { type: "disabled" } : e.effort && e.effort !== "default" && (i.thinking = { type: "adaptive" }, i.output_config = { effort: e.effort })) : e.format === "responses" ? (i = {
		model: e.model,
		input: r,
		max_output_tokens: 8192,
		stream: e.stream ?? !0,
		store: !1
	}, n && (i.instructions = n), e.effort && e.effort !== "default" && (i.reasoning = { effort: e.effort })) : (n && r.unshift({
		role: "system",
		content: n
	}), /^openpangu-/i.test(e.model) && e.effort === "none" ? i.chat_template_kwargs = { thinking: !1 } : e.effort && e.effort !== "default" && (i.reasoning_effort = e.effort)), e.serviceTier && e.serviceTier !== "default" && (i[I(e.format)] = e.serviceTier), i;
}
function B(e) {
	let t = [], n = [], r = 0;
	for (let i of String(e).matchAll(/\d+/g)) {
		let a = String(e).slice(r, i.index), o = Number(i[0]);
		n.length && /\p{L}/u.test(a) && (t.push(n), n = []), o >= 1 && o <= 355 && n.push(o), r = i.index + i[0].length;
	}
	return n.length && t.push(n), t.reduce((e, t) => t.length > e.length ? t : e, []);
}
//#endregion
//#region shared/throughput.ts
var ee = 250, te = 4, V = 16, H = [.5, 2], U = 1500;
async function ne(e, t) {
	if (t === Infinity) return e.read();
	let n = () => {}, r = new Promise((e) => {
		let r = setTimeout(e, Math.max(0, t - performance.now()));
		n = () => clearTimeout(r);
	});
	try {
		return await Promise.race([e.read(), r]);
	} finally {
		n();
	}
}
function W(e) {
	let t = 0;
	for (let [n] of e.matchAll(/ ?\p{L}+|\p{N}+|\s+|[^\s\p{L}\p{N}]+/gu)) t += /\p{N}/u.test(n) ? Math.ceil(n.length / 3) : /\p{L}/u.test(n) ? Math.ceil(n.length / 4) : 1;
	return t;
}
function G(e) {
	let t = e && typeof e == "object" ? e : {}, n = t.completion_tokens ?? t.output_tokens;
	if (typeof n != "number" || n <= 0) return;
	let r = (t.completion_tokens_details ?? t.output_tokens_details)?.reasoning_tokens;
	return {
		output: n,
		reasoning: typeof r == "number" ? r : void 0
	};
}
function K(e = performance.now()) {
	let t = "", n = 0, r, i = 0, a = 0, o = 0;
	return {
		reasoning() {
			r ??= performance.now();
		},
		update(e) {
			if (e.length <= t.length) return;
			let r = performance.now();
			n || (i = r, a = e.length), t = e, o = r, n++;
		},
		result(s) {
			if (!n) return;
			let c = i - e, l = W(t), u = (l - W(t.slice(0, a))) / l, d = G(s), f = (e) => e >= H[0] * l, p = (e) => f(e) && e <= H[1] * l, m = l * u, h = o - i, g = !0;
			if (d?.reasoning !== void 0) {
				let e = d.output - d.reasoning;
				p(e) && (m = e * u, g = !1);
			} else d && r !== void 0 && r < i ? f(d.output) && (m = d.output, h = o - r, g = !1) : d && p(d.output) && (m = d.output * u, g = !1);
			return n < te || h < ee || m < V ? { ttftMs: c } : {
				ttftMs: c,
				tokensPerSecond: m * 1e3 / h,
				...g ? { estimated: g } : {}
			};
		}
	};
}
//#endregion
//#region shared/completion.ts
var q = (e, t, n) => Object.assign(Error(e), { code: t }, n);
function re(e) {
	return typeof e == "object" && !!e && !Array.isArray(e);
}
function J(e) {
	return re(e) ? e : {};
}
function Y(e) {
	return Array.isArray(e) ? e.map(J) : [];
}
function X(e) {
	return typeof e == "string" ? e : "";
}
var Z = (e) => Y(e.output).filter((e) => e.type === "message").flatMap((e) => Y(e.content)).filter((e) => e.type === "output_text").map((e) => X(e.text)).join("");
async function ie(e, t, n, r, i, a) {
	let o = "", s = "", c = "", l = !1, u = !1, d = !1, f, p, m, h, g = () => ({
		text: o,
		responseModel: f,
		responseId: p,
		usage: h,
		providerReported: m,
		finishReason: c || void 0,
		capped: d,
		completion: d ? "truncated" : l && [
			"stop",
			"end_turn",
			"completed"
		].includes(c) ? "complete" : [
			"length",
			"max_tokens",
			"incomplete",
			"max_output_tokens"
		].includes(c) || u && !l && o.length > 0 ? "truncated" : "unknown"
	}), _ = () => r?.(g()), v = (e) => {
		let t = J(e);
		typeof t.model == "string" && (f = t.model), typeof t.id == "string" && (p = t.id), typeof t.provider == "string" && (m = t.provider), t.usage && (h = t.usage);
	}, y = (e) => {
		if (s += e, a?.update(s), d || (o += e, n?.(o), _(), i === void 0)) return;
		let t = B(o.replace(/\d+$/, ""));
		t.length >= i && (o = t.slice(0, i).join(", "), d = !0);
	};
	try {
		if (!e.ok) {
			let t;
			try {
				t = J(await e.json());
			} catch {
				throw q(`代理不可用（HTTP ${e.status}），请确认站点包含 API 代理函数`, "proxy_unavailable", { httpStatus: e.status });
			}
			v(t);
			let n = J(t.error);
			throw q(`HTTP ${e.status}：${X(n.message) || X(t.message) || "请求失败"}`, n.code === "upstream_not_api" ? "upstream_not_api" : "http", { httpStatus: e.status });
		}
		if (e.headers.get("content-type")?.includes("text/event-stream")) {
			if (!e.body) throw q("接口未返回流式正文", "no_stream_body");
			let r = e.body.getReader(), i = new TextDecoder(), s = "", u = (e) => {
				let r = e.split(/\r?\n/).filter((e) => e.startsWith("data:")).map((e) => e.slice(5).replace(/^ /, "")).join("\n");
				if (!r) return;
				if (r.trim() === "[DONE]") {
					l = !0, _();
					return;
				}
				let i;
				try {
					i = J(JSON.parse(r));
				} catch {
					throw q("流式数据不是有效的 JSON", "bad_stream_json");
				}
				let s = h;
				if (v(i), v(i.response), i.error || i.type === "error") throw q(X(J(i.error).message) || X(i.message) || "上游流式调用失败", "upstream_stream_error");
				if (t === "openai") {
					let e = Y(i.choices), t = e.find((e) => e.index === 0) ?? e[0] ?? {}, n = J(t.delta);
					(n.reasoning_content || n.reasoning) && a?.reasoning(), n.refusal && (c = "refusal"), t.finish_reason && (c = X(t.finish_reason)), typeof n.content == "string" && y(n.content);
				} else if (t === "anthropic") {
					let e = J(i.content_block), t = J(i.delta);
					i.type === "message_start" && v(i.message), (e.type === "thinking" || e.type === "redacted_thinking" || t.type === "thinking_delta") && a?.reasoning(), i.type === "content_block_start" && e.type === "text" && e.text && y(X(e.text)), i.type === "content_block_delta" && t.type === "text_delta" && y(X(t.text)), i.type === "message_delta" && (c = X(t.stop_reason) || c, h = {
						...J(s),
						...J(i.usage)
					}), i.type === "message_stop" && (l = !0);
				} else {
					if (X(i.type).startsWith("response.reasoning") && a?.reasoning(), i.type === "response.output_text.delta" && y(X(i.delta)), i.type === "response.output_item.done" && !o) {
						let e = Z({ output: [i.item] });
						e && y(e);
					}
					let e = X(i.type), t = J(i.response);
					if ([
						"response.completed",
						"response.failed",
						"response.incomplete"
					].includes(e)) {
						c = X(t.status) || e.slice(9), l = e === "response.completed";
						let r = Z(t);
						if (r && !d && (o = r, n?.(o)), _(), !l) throw q(X(J(t.error).message) || "Responses 输出未完整结束", "responses_incomplete");
					}
				}
				_();
			}, f = Infinity, p = !0, m = "", g = () => !l && (!d || !!a && p), b = (e) => {
				if (!d) return u(e);
				try {
					u(e);
				} catch {
					p = !1;
				}
			};
			try {
				for (; g();) {
					d && f === Infinity && (f = performance.now() + U, m = c);
					let e = await ne(r, f);
					if (!e) break;
					let { done: t, value: n } = e;
					s += t ? i.decode() : i.decode(n, { stream: !0 });
					let a;
					for (; g() && (a = /\r?\n\r?\n/.exec(s));) b(s.slice(0, a.index)), s = s.slice(a.index + a[0].length);
					if (t) {
						g() && s.trim() && b(s);
						break;
					}
				}
				f !== Infinity && (c = m);
			} finally {
				r.cancel().catch(() => {}), r.releaseLock();
			}
		} else {
			let r;
			try {
				r = J(await e.json());
			} catch {
				throw q("接口未返回 JSON 或 SSE，请检查部署是否包含 API Function", "not_json");
			}
			if (v(r), t === "responses") o = Z(r), c = X(r.status), l = r.status === "completed";
			else if (t === "anthropic") o = Y(r.content).filter((e) => e.type === "text").map((e) => X(e.text)).join(""), c = X(r.stop_reason), l = !0;
			else {
				let e = Y(r.choices)[0] ?? {}, t = J(e.message);
				o = X(t.content), c = t.refusal ? "refusal" : X(e.finish_reason), l = !0;
			}
			n?.(o), _();
		}
		if (u = !0, ["refusal", "content_filter"].includes(c)) throw q("渠道拒绝了此请求", "refused");
		if (!d && g().completion !== "complete") throw q("输出未完整结束，本条不计入检测或入库", "incomplete");
		if (i !== void 0 && !d) {
			let e = B(o);
			e.length > i && (o = e.slice(0, i).join(", "), d = !0);
		}
		if (!o) throw q("输出未完整结束，本条不计入检测或入库", "incomplete");
		return g();
	} catch (e) {
		u = !0, _();
		let t = e instanceof Error ? e : Error(String(e));
		throw Object.assign(t, { completionDetails: {
			...g(),
			finish: c,
			terminal: l
		} }), t;
	}
}
//#endregion
//#region shared/api-url.ts
function ae(e) {
	let t = e.hostname.replace(/\.$/, "");
	if (t.startsWith("[")) {
		let e = t.slice(1, -1);
		if (e.startsWith("::ffff:")) {
			let t = e.slice(7).split(":");
			if (t.length !== 2) return !1;
			let n = Number.parseInt(t[0], 16), r = Number.parseInt(t[1], 16);
			return oe([
				n >> 8,
				n & 255,
				r >> 8,
				r & 255
			]);
		}
		return e === "::1" || /^(?:f[cd][0-9a-f]{2}|fe[89ab][0-9a-f]):/.test(e);
	}
	return /^\d+\.\d+\.\d+\.\d+$/.test(t) ? oe(t.split(".").map(Number)) : !t.includes(".") || /(?:^|\.)(?:localhost|local|internal|lan|home\.arpa)$/.test(t);
}
function oe([e, t]) {
	return e === 127 || e === 10 || e === 172 && t >= 16 && t <= 31 || e === 192 && t === 168 || e === 169 && t === 254;
}
//#endregion
//#region shared/detection.ts
var Q = (e, t, n) => Object.assign(Error(e), { code: t }, n), $ = (e, t, n, r) => {
	let i = {
		"Content-Type": "application/json",
		Accept: n.stream ? "text/event-stream" : "application/json"
	};
	return t.format === "anthropic" ? (i["x-api-key"] = t.apiKey, i["anthropic-version"] = "2023-06-01", R(t) && (i["anthropic-beta"] = L)) : i.Authorization = "Bearer " + t.apiKey, fetch(e, {
		method: "POST",
		headers: i,
		body: JSON.stringify(n),
		signal: r,
		redirect: "error"
	});
};
function se(e) {
	let t;
	try {
		t = new URL(e.baseUrl);
	} catch {
		throw Q("请输入有效的 Base URL", "invalid_base_url");
	}
	if (!(t.protocol === "https:" || t.protocol === "http:" && ae(t)) || t.username || t.password || t.search || t.hash) throw Q("Base URL 格式不正确", "invalid_base_url");
	let n = t.href.replace(/\/$/, "");
	return e.format === "responses" ? n.endsWith("/responses") ? n : n + (n.endsWith("/v1") ? "/responses" : "/v1/responses") : e.format === "anthropic" ? n.endsWith("/messages") ? n : n + (n.endsWith("/v1") ? "/messages" : "/v1/messages") : n.endsWith("/chat/completions") ? n : n + (n.endsWith("/v1") ? "/chat/completions" : "/v1/chat/completions");
}
async function ce(e, t, n = "", r, i, a = $, o) {
	let s = z(e, t, n);
	e.format === "openai" && s.stream && (s.stream_options = { include_usage: !0 });
	let c = AbortSignal.timeout(F), l = r ? AbortSignal.any([r, c]) : c, u = K();
	try {
		let t = await a(se(e), e, s, l), n = t.headers.get("content-type")?.includes("text/event-stream"), r = await ie(t, e.format, i, void 0, o, n ? u : void 0);
		return {
			...r,
			throughput: n ? u.result(r.usage) : void 0
		};
	} catch (t) {
		if (r?.aborted) throw Q("已取消请求", "aborted");
		if (c.aborted) throw Q("上游请求超时，请重试", "timeout");
		if (t instanceof TypeError) throw Q("API 连接失败，请检查地址和网络", "network");
		if (t instanceof Error) {
			let n = t;
			throw e.apiKey && (n.message = n.message.replaceAll(e.apiKey, "[REDACTED]")), n;
		}
		throw Q("调用失败", "network");
	}
}
async function le(e, t, n, r, i = $) {
	let a = t.map((e) => ({
		text: "",
		expected_count: e.expected_count
	})), o = [], s = t.map(() => ({
		text: "",
		status: "等待发送",
		state: "pending"
	})), c = 0, l = 0, u = (e, i) => {
		r?.aborted || n({
			completed: l,
			total: t.length,
			accepted: c,
			message: e,
			challengeIndex: i,
			challenges: s.map((e) => ({ ...e })),
			outputs: a.map((e) => ({ ...e }))
		});
	}, d = async (n) => {
		r?.throwIfAborted(), s[n] = {
			...s[n],
			status: "正在请求",
			state: "requesting"
		}, u(`正在请求挑战 ${n + 1}`, n);
		try {
			let o = await ce(e, t[n].prompt, "", r, (t) => {
				s[n] = {
					text: t,
					status: "正在接收输出",
					state: "streaming"
				}, u(e.parallel ? "三个挑战并行处理中" : `挑战 ${n + 1} 正在接收输出`, n);
			}, i, e.relaxed ? t[n].expected_count : void 0);
			if (s[n].text = o.text, s[n].throughput = o.throughput, B(o.text).length < Math.max(80, Math.ceil(t[n].expected_count * .55))) throw Q("有效数字不足", "insufficient_numbers");
			a[n] = {
				text: o.text,
				expected_count: t[n].expected_count
			}, c++, s[n] = {
				...s[n],
				status: o.capped ? "capped" : "done",
				state: o.capped ? "capped" : "done"
			};
		} catch (e) {
			if (r?.aborted) throw Q("已取消请求", "aborted");
			let t = e, i = t instanceof Error ? t.message : "请求失败";
			o.push(i), s[n] = {
				...s[n],
				status: `未采用：${i}`,
				state: "rejected",
				error: i,
				errorCode: t?.code,
				httpStatus: t?.httpStatus
			};
		}
		l++, u(o.length ? `已完成 ${l} 次，${o.length} 次未采用：${o.at(-1)}` : `已完成 ${l} 次请求`, n);
	};
	if (e.retry) {
		// Keep all three scoring slots, but only send the selected challenge.
		const { index, samples } = e.retry;
		for (let k = 0; k < t.length; k++) {
			if (k === index) continue;
			s[k] = { ...samples[k] };
			if (["done", "capped"].includes(s[k].state)) {
				a[k].text = s[k].text;
				c++;
			}
			l++;
		}
		await d(index);
	} else if (e.parallel) {
		let e = (await Promise.allSettled(t.map((e, t) => d(t)))).find((e) => e.status === "rejected");
		if (e?.status === "rejected") throw e.reason;
	} else for (let e = 0; e < t.length; e++) await d(e);
	if (!c) {
		let e = s.find((e) => e.state === "rejected");
		throw Q(o[0] || "没有获得有效输出", e?.errorCode || "no_output", { httpStatus: e?.httpStatus });
	}
	return a;
}
Array.from({ length: 24 }, (e, t) => 1 + t * 354 / 23);
//#endregion
//#region shared/shared-detector.ts
function ue(e, t) {
	return t.schema === "shared-detector-v2" && e.built_at === t.bank_built_at && e.models.length === t.model_ids.length && e.models.every((e, n) => e.id === t.model_ids[n] && e.response_count === t.response_counts[n]);
}
//#endregion
//#region integration/engine.ts
var de = "/lm-detector/data/", fe = "/api/lm-detector/v1/chat/completions", pe = "/api/lm-detector/reference", me = "/api/lm-detector/score", he = () => new DOMException("Detection cancelled.", "AbortError");
async function ge(e, t) {
	let n = await fetch(me, {
		method: "POST",
		credentials: "same-origin",
		redirect: "error",
		cache: "no-store",
		headers: {
			"Content-Type": "application/json",
			Accept: "application/json"
		},
		body: JSON.stringify({ outputs: e }),
		signal: t
	});
	if (!n.ok) throw Error(`Server scoring failed (${n.status})`);
	let r = await n.json();
	if (!r?.analysis || !Array.isArray(r.analysis.results)) throw Error("Invalid server scoring response.");
	return r.analysis;
}
var _e = (e, t, n, r) => {
	let i = { ...n };
	return delete i.max_tokens, fetch(fe, {
		method: "POST",
		credentials: "same-origin",
		redirect: "error",
		cache: "no-store",
		headers: {
			"Content-Type": "application/json",
			Accept: n.stream ? "text/event-stream" : "application/json"
		},
		body: JSON.stringify(i),
		signal: r
	});
};
async function ve(e, t) {
	let n = await fetch(`${de}${e}`, {
		signal: t,
		credentials: "same-origin",
		redirect: "error",
		cache: e.startsWith("chunks/") ? "force-cache" : "no-cache"
	});
	if (!n.ok) throw Error(`Reference data request failed (${n.status}): ${e}`);
	return n;
}
function ye(e) {
	let t = new Uint8Array(e.reduce((e, t) => e + t.length, 0)), n = 0;
	for (let r of e) t.set(r, n), n += r.length;
	return t;
}
async function be(e, t, n, r) {
	let i = t[e];
	if (!i || !Array.isArray(i.parts) || !i.parts.length || !Number.isFinite(i.bytes) || i.bytes <= 0 || !i.parts.every((e) => typeof e == "string" && /^[\w.-]+$/.test(e) && e !== "." && e !== "..")) throw Error(`Invalid reference manifest entry: ${e}`);
	let a = 0, o = -1, s = () => {
		let t = Math.floor(a * 100 / i.bytes);
		t !== o && (o = t, r({
			phase: "loading",
			file: e,
			loaded: a,
			total: i.bytes
		}));
	};
	s();
	let c = await Promise.all(i.parts.map(async (e) => {
		let t = await ve(`chunks/${e}`, n);
		if (!t.body) throw Error(`Reference data has no response body: ${e}`);
		let r = t.body.getReader(), i = [];
		try {
			for (;;) {
				n.throwIfAborted();
				let e = await r.read();
				if (e.done) break;
				i.push(e.value), a += e.value.length, s();
			}
		} finally {
			r.releaseLock();
		}
		return ye(i);
	}));
	if (n.throwIfAborted(), a !== i.bytes) throw Error(`Incomplete reference download: ${e}`);
	return O(ye(c));
}
function xe(e, t, n, r) {
	return new Promise((i, a) => {
		if (r.aborted) {
			a(he());
			return;
		}
		let o, s = () => {
			r.removeEventListener("abort", l), o?.terminate();
		}, c = (e) => {
			s(), a(e);
		}, l = () => c(he());
		r.addEventListener("abort", l, { once: !0 });
		try {
			o = new Worker(new URL(
				/* @vite-ignore */
				"/lm-detector/native/assets/fingerprint.worker-C9uDQxmJ.js",
				"" + import.meta.url
			), { type: "module" }), o.onmessage = ({ data: e }) => {
				s(), e.error ? a(Error(e.error)) : !e.result || !Array.isArray(e.result.results) ? a(/* @__PURE__ */ Error("Invalid scoring worker response.")) : i(e.result);
			}, o.onerror = () => c(/* @__PURE__ */ Error("Fingerprint scoring worker failed to start or run.")), o.onmessageerror = () => c(/* @__PURE__ */ Error("Fingerprint scoring worker response could not be read.")), o.postMessage({
				action: "analyze",
				outputs: e,
				bank: t,
				detector: n,
				options: { allowPartial: !0 }
			});
		} catch (e) {
			c(e instanceof Error ? e : /* @__PURE__ */ Error("Fingerprint scoring worker unavailable."));
		}
	});
}
async function Se(e = {}) {
	let t = !1, n = (n) => {
		if (!t) try {
			e.onProgress?.(n);
		} catch (e) {
			console.error("Detector progress callback failed.", e);
		}
	}, r = new AbortController(), i = () => r.abort();
	e.signal?.aborted ? i() : e.signal?.addEventListener("abort", i, { once: !0 });
	let a, o, s = !1, c = [];
	try {
		r.signal.throwIfAborted(), n({
			phase: "loading",
			file: "reference",
			loaded: 0,
			total: 1
		});
		let e = await fetch(pe, {
			signal: r.signal,
			credentials: "same-origin",
			redirect: "error",
			cache: "no-store"
		}).catch(() => null);
		if (e && e.ok) {
			let t = await e.json();
			Array.isArray(t?.models) && t.models.length > 0 && (s = !0, c = t.models.map(({ id: e, display_name: t, family: n, family_name: r }) => ({
				id: e,
				display_name: t,
				family: n,
				family_name: r
			})), n({
				phase: "loading",
				file: "reference",
				loaded: 1,
				total: 1
			}));
		}
		if (!s) {
			n({
				phase: "loading",
				file: "manifest.json",
				loaded: 0,
				total: 0
			});
			let e = await (await ve("manifest.json", r.signal)).json(), [t, i] = await Promise.all([be("unified_bank.json", e, r.signal, n), be("shared_detector.bin", e, r.signal, n)]);
			if (r.signal.throwIfAborted(), a = JSON.parse(new TextDecoder().decode(t)), o = P(i), !Array.isArray(a?.models) || !ue(a, o)) throw Error("The reference bank does not match the detector.");
			c = a.models.map(({ id: e, display_name: t, family: n, family_name: r }) => ({
				id: e,
				display_name: t,
				family: n,
				family_name: r
			}));
		}
	} catch (e) {
		let t = r.signal.aborted;
		r.abort();
		let i = t ? he() : e instanceof Error ? e : /* @__PURE__ */ Error("Reference data could not be loaded.");
		throw n(t ? {
			phase: "cancelled",
			samples: []
		} : {
			phase: "error",
			error: i,
			samples: []
		}), i;
	} finally {
		e.signal?.removeEventListener("abort", i);
	}
	let l = c, u, d = {
		get models() {
			return l.map((e) => ({ ...e }));
		},
		async run(e) {
			if (t) throw Error("Detector has been disposed.");
			if (u) throw Error("A detection is already running.");
			if (typeof e.model != "string" || !e.model.trim()) throw Error("Select a gateway model first.");
			let r = e.model.trim(), i = new AbortController();
			u = i;
			let c = i.signal, l = () => i.abort();
			e.signal?.aborted ? l() : e.signal?.addEventListener("abort", l, { once: !0 });
			let d = [], f, p, m;
			try {
				c.throwIfAborted();
				const retry = e.retry;
				if (retry && (retry.model !== r || ![0, 1, 2].includes(retry.index) || retry.challenges?.length !== 3 || retry.samples?.length !== 3)) throw Error("Invalid retry session.");
				let t = retry ? retry.challenges : N(3);
				d = t.map((_, index) => retry && index !== retry.index ? retry.samples[index] : ({
					text: "",
					status: "等待发送",
					state: "pending"
				}));
				let i = {
					baseUrl: "http://localhost",
					apiKey: "",
					format: "openai",
					model: r,
					effort: e.effort ?? "default",
					stream: !0,
					retry,
					parallel: retry ? false : e.parallel ?? !1
				};
				n({
					phase: "sampling",
					model: r,
					challenges: t,
					progress: {
						completed: 0,
						accepted: 0,
						total: 3,
						message: "等待发送",
						challenges: d
					}
				});
				let l = await le(i, t, (e) => {
					d = e.challenges ?? d, n({
						phase: "sampling",
						model: r,
						challenges: t,
						progress: e
					});
				}, c, _e);
				c.throwIfAborted(), n({
					phase: "scoring",
					model: r,
					outputs: l,
					samples: d
				});
				let u = s ? await ge(l, c) : await xe(l, a, o, c);
				c.throwIfAborted(), p = {
					model: r,
					challenges: t,
					outputs: l,
					samples: d,
					analysis: u
				}, f = {
					phase: "complete",
					result: p
				};
			} catch (e) {
				m = c.aborted ? he() : e instanceof Error ? e : /* @__PURE__ */ Error("Detection failed."), d = d.map((e) => [
					"pending",
					"requesting",
					"streaming"
				].includes(e.state ?? "") ? {
					...e,
					state: "stopped",
					status: c.aborted ? "已取消" : "已停止"
				} : e), f = c.aborted ? {
					phase: "cancelled",
					model: r,
					samples: d
				} : {
					phase: "error",
					model: r,
					error: m,
					samples: d
				};
			} finally {
				e.signal?.removeEventListener("abort", l), u = void 0;
			}
			if (n(f), m) throw m;
			return p;
		},
		abort() {
			u?.abort();
		},
		dispose() {
			t = !0, u?.abort(), a = void 0, o = void 0;
		}
	};
	return n({
		phase: "ready",
		models: d.models
	}), d;
}
//#endregion
export { Se as createDetector };
