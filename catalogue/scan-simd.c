/* Calcul des empreintes et comparaisons du scanner (js/scan.js), en WebAssembly SIMD.
 * Même calcul que la version JavaScript de js/scan.js, qui reste utilisée si le navigateur n'a pas SIMD.
 * Reconstruire js/scan-simd.js : voir la commande en tête de ce fichier généré. */
#include <wasm_simd128.h>
#include <stdint.h>
#define W 12
#define H 16
#define CW 6
#define CH 8
#define NL (W * H)
#define NC (CW * CH * 2)
#define RAW (NL + NC)
#define DIM 128
#define X(n) __attribute__((export_name(n)))

static const float *P, *mu;   /* projection, moyenne */
static const int8_t *Q;       /* empreintes du catalogue */
static const float *N;
static const v128_t *B;       /* signes, 128 bits par image */
static float *F;              /* image filmée : lumière, deux écarts de couleur, 0 */
static uint16_t *near_, *from_;
static float raw[RAW] __attribute__((aligned(16)));

X("init") void init(float *m, float *p, int8_t *q, float *n, v128_t *b, uint16_t *ne, uint16_t *fr, float *f) { mu = m; P = p; Q = q; N = n; B = b; near_ = ne; from_ = fr; F = f; }

X("frame") void frame(const uint8_t *d, int n) {
  for (int k = 0; k < n; k++, d += 4) {
    float R = d[0], G = d[1], C = d[2];
    wasm_v128_store(F + k * 4, wasm_f32x4_make((0.3f * R + 0.59f * G + 0.11f * C) / 16, (R - G) / 64, ((R + G) / 2 - C) / 64, 0));
  }
}

static inline int refl(int i, int n) { return i < 0 ? -1 - i : i >= n ? 2 * n - 1 - i : i; }
static void blur5(const float *s, float *o) {
  float t[NL];
  for (int y = 0; y < H; y++) for (int x = 0; x < W; x++) { float a = 0; for (int j = -2; j <= 2; j++) a += s[y * W + refl(x + j, W)]; t[y * W + x] = a; }
  for (int y = 0; y < H; y++) {
    const float *a = t + refl(y - 2, H) * W, *b = t + refl(y - 1, H) * W, *c = t + y * W, *d = t + refl(y + 1, H) * W, *e = t + refl(y + 2, H) * W;
    for (int x = 0; x < W; x++) o[y * W + x] = (a[x] + b[x] + c[x] + d[x] + e[x]) / 25;
  }
}
static inline float sum(v128_t v) { return wasm_f32x4_extract_lane(v, 0) + wasm_f32x4_extract_lane(v, 1) + wasm_f32x4_extract_lane(v, 2) + wasm_f32x4_extract_lane(v, 3); }

/* un point de l'image, entre ses quatre voisins */
#define POINT(e) { \
  const float *q = F + wasm_i32x4_extract_lane(at, e) * 4; \
  const v128_t va = wasm_i32x4_shuffle(a, a, e, e, e, e), vb = wasm_i32x4_shuffle(b, b, e, e, e, e); \
  const v128_t q0 = wasm_v128_load(q), q2 = wasm_v128_load(q + w * 4); \
  const v128_t t = wasm_f32x4_add(q0, wasm_f32x4_mul(va, wasm_f32x4_sub(wasm_v128_load(q + 4), q0))); \
  const v128_t u = wasm_f32x4_add(q2, wasm_f32x4_mul(va, wasm_f32x4_sub(wasm_v128_load(q + w * 4 + 4), q2))); \
  s = wasm_f32x4_add(s, wasm_f32x4_add(t, wasm_f32x4_mul(vb, wasm_f32x4_sub(u, t)))); \
}

X("describe") void describe(float *out, int w, int h, float cx, float cy, float cw, float co, float si) {
  static float lum[NL], tmp[NL], dev[NL], col[NC];
  const float pw = cw / 48, ph = cw * (88.f / 63.f) / 64, ux = pw * co, uy = pw * si;
  const v128_t zero = wasm_f32x4_splat(0), lx = wasm_f32x4_splat(w - 1.001f), hy = wasm_f32x4_splat(h - 1.001f), dx = wasm_f32x4_splat(4 * ux), dy = wasm_f32x4_splat(4 * uy);
  for (int i = 0; i < NL; i++) lum[i] = 0;
  for (int i = 0; i < NC; i++) col[i] = 0;
  for (int y = 0; y < 64; y++) {
    const float v = (y - 31.5f) * ph;
    float *l = lum + (y >> 2) * W, *c = col + (y >> 3) * CW * 2;
    v128_t vx = wasm_f32x4_add(wasm_f32x4_splat(cx - v * si), wasm_f32x4_mul(wasm_f32x4_splat(ux), wasm_f32x4_const(-23.5f, -22.5f, -21.5f, -20.5f)));
    v128_t vy = wasm_f32x4_add(wasm_f32x4_splat(cy + v * co), wasm_f32x4_mul(wasm_f32x4_splat(uy), wasm_f32x4_const(-23.5f, -22.5f, -21.5f, -20.5f)));
    for (int g = 0; g < 12; g++, vx = wasm_f32x4_add(vx, dx), vy = wasm_f32x4_add(vy, dy)) {
      const v128_t fx = wasm_f32x4_pmin(wasm_f32x4_pmax(vx, zero), lx), fy = wasm_f32x4_pmin(wasm_f32x4_pmax(vy, zero), hy);
      const v128_t ix = wasm_i32x4_trunc_sat_f32x4(fx), iy = wasm_i32x4_trunc_sat_f32x4(fy);
      const v128_t a = wasm_f32x4_sub(fx, wasm_f32x4_convert_i32x4(ix)), b = wasm_f32x4_sub(fy, wasm_f32x4_convert_i32x4(iy));
      const v128_t at = wasm_i32x4_add(wasm_i32x4_mul(iy, wasm_i32x4_splat(w)), ix);
      v128_t s = zero;
      POINT(0) POINT(1) POINT(2) POINT(3)
      l[g] += wasm_f32x4_extract_lane(s, 0);
      c[(g >> 1) * 2] += wasm_f32x4_extract_lane(s, 1);
      c[(g >> 1) * 2 + 1] += wasm_f32x4_extract_lane(s, 2);
    }
  }
  blur5(lum, tmp);
  for (int i = 0; i < NL; i++) { lum[i] -= tmp[i]; dev[i] = lum[i] * lum[i]; }
  blur5(dev, tmp);
  for (int i = 0; i < NL; i++) raw[i] = lum[i] / (__builtin_sqrtf(tmp[i]) + 14);
  float m0 = 0, m1 = 0, s = 0;
  for (int i = 0; i < NC; i += 2) { m0 += col[i]; m1 += col[i + 1]; }
  m0 /= NC / 2; m1 /= NC / 2;
  for (int i = 0; i < NC; i += 2) { col[i] -= m0; col[i + 1] -= m1; s += col[i] * col[i] + col[i + 1] * col[i + 1]; }
  s = 1 / (__builtin_sqrtf(s / NC) + 10);
  for (int i = 0; i < NC; i++) raw[NL + i] = col[i] * s;
  for (int i = 0; i < RAW; i++) raw[i] -= mu[i];
  float z = 0;
  for (int i = 0; i < DIM; i++) {
    const float *p = P + i * RAW;
    v128_t a = wasm_f32x4_splat(0), b = a, c = a, d = a;
    for (int j = 0; j < RAW; j += 16) {
      a = wasm_f32x4_add(a, wasm_f32x4_mul(wasm_v128_load(p + j), wasm_v128_load(raw + j)));
      b = wasm_f32x4_add(b, wasm_f32x4_mul(wasm_v128_load(p + j + 4), wasm_v128_load(raw + j + 4)));
      c = wasm_f32x4_add(c, wasm_f32x4_mul(wasm_v128_load(p + j + 8), wasm_v128_load(raw + j + 8)));
      d = wasm_f32x4_add(d, wasm_f32x4_mul(wasm_v128_load(p + j + 12), wasm_v128_load(raw + j + 12)));
    }
    const float t = sum(wasm_f32x4_add(wasm_f32x4_add(a, b), wasm_f32x4_add(c, d)));
    out[i] = t; z += t * t;
  }
  z = 1 / (z > 0 ? __builtin_sqrtf(z) : 1);
  for (int i = 0; i < DIM; i++) out[i] *= z;
}

X("sim") float sim(int k, const float *d) {
  const int8_t *q = Q + k * DIM;
  v128_t a = wasm_f32x4_splat(0), b = a;
  for (int j = 0; j < DIM; j += 8) {
    const v128_t v = wasm_i16x8_load8x8(q + j);
    a = wasm_f32x4_add(a, wasm_f32x4_mul(wasm_f32x4_convert_i32x4(wasm_i32x4_extend_low_i16x8(v)), wasm_v128_load(d + j)));
    b = wasm_f32x4_add(b, wasm_f32x4_mul(wasm_f32x4_convert_i32x4(wasm_i32x4_extend_high_i16x8(v)), wasm_v128_load(d + j + 4)));
  }
  return sum(wasm_f32x4_add(a, b)) * N[k];
}

/* Premier tri : nombre de signes différents, gardé s'il est meilleur que pour les cadrages précédents. */
X("scan") void scan(const v128_t *q, int n, int c) {
  const v128_t s = wasm_v128_load(q);
  for (int k = 0; k < n; k++) {
    const v128_t t = wasm_i32x4_extadd_pairwise_i16x8(wasm_i16x8_extadd_pairwise_i8x16(wasm_i8x16_popcnt(wasm_v128_xor(wasm_v128_load(B + k), s))));
    const v128_t u = wasm_i32x4_add(t, wasm_i32x4_shuffle(t, t, 2, 3, 0, 1));
    const int h = wasm_i32x4_extract_lane(u, 0) + wasm_i32x4_extract_lane(u, 1);
    if (h < near_[k]) { near_[k] = h; from_[k] = c; }
  }
}
