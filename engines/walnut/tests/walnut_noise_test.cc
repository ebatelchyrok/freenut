// Unit tests for third_party/walnut/walnut_noise.h (no Chromium needed).
#include "third_party/walnut/walnut_noise.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <random>
#include <vector>

#include "test_util.h"

namespace {

using walnut::CanvasRegion;
using walnut::PixelOrder;

struct Image {
  int w = 0;
  int h = 0;
  std::vector<uint8_t> px;  // RGBA, unpremultiplied
  uint8_t* at(int x, int y) { return px.data() + (static_cast<size_t>(y) * w + x) * 4; }
  const uint8_t* at(int x, int y) const {
    return px.data() + (static_cast<size_t>(y) * w + x) * 4;
  }
};

// A canvas-like test image: transparent background, solid rectangles,
// a horizontal gradient band and anti-aliased-looking noise blobs.
Image MakeScene(int w, int h, uint32_t salt) {
  Image img{w, h, std::vector<uint8_t>(static_cast<size_t>(w) * h * 4, 0)};
  std::mt19937 rng(salt);
  for (int r = 0; r < 6; ++r) {
    const int x0 = rng() % w, y0 = rng() % h;
    const int x1 = std::min(w, x0 + 4 + static_cast<int>(rng() % (w / 2)));
    const int y1 = std::min(h, y0 + 4 + static_cast<int>(rng() % (h / 2)));
    const uint8_t c[4] = {static_cast<uint8_t>(rng()), static_cast<uint8_t>(rng()),
                          static_cast<uint8_t>(rng()), 255};
    for (int y = y0; y < y1; ++y)
      for (int x = x0; x < x1; ++x) std::memcpy(img.at(x, y), c, 4);
  }
  for (int y = h / 3; y < h / 3 + 5 && y < h; ++y)
    for (int x = 0; x < w; ++x) {
      uint8_t* p = img.at(x, y);
      p[0] = static_cast<uint8_t>(x * 255 / std::max(1, w - 1));
      p[1] = 40;
      p[2] = static_cast<uint8_t>(255 - p[0]);
      p[3] = static_cast<uint8_t>(128 + (x % 128));
    }
  for (int i = 0; i < w * h / 10; ++i) {
    uint8_t* p = img.at(rng() % w, rng() % h);
    p[0] = static_cast<uint8_t>(rng());
    p[3] = static_cast<uint8_t>(1 + rng() % 255);
  }
  return img;
}

void PerturbFull(uint64_t seed, Image& img) {
  CanvasRegion region{0, 0, img.w, img.h};
  walnut::PerturbPixels(seed, img.px.data(), img.w, img.h,
                        static_cast<size_t>(img.w) * 4, PixelOrder::kRGBA,
                        region);
}

// Mirrors StaticBitmapImage::WalnutReadPixelsWithNoise(): clip to the canvas,
// read one extra column/row, perturb, copy the requested part, leave the
// out-of-canvas part transparent black (ImageData is zero initialised).
Image ReadRect(uint64_t seed, const Image& canvas, int sx, int sy, int sw, int sh) {
  Image out{sw, sh, std::vector<uint8_t>(static_cast<size_t>(sw) * sh * 4, 0)};
  const int l = std::max(sx, 0), t = std::max(sy, 0);
  const int r = std::min(sx + sw, canvas.w), b = std::min(sy + sh, canvas.h);
  if (l >= r || t >= b) return out;
  const int er = std::min(r + 1, canvas.w), eb = std::min(b + 1, canvas.h);
  const int ew = er - l, eh = eb - t;
  std::vector<uint8_t> tmp(static_cast<size_t>(ew) * eh * 4);
  for (int y = 0; y < eh; ++y)
    std::memcpy(&tmp[static_cast<size_t>(y) * ew * 4], canvas.at(l, t + y),
                static_cast<size_t>(ew) * 4);
  CanvasRegion region{l, t, canvas.w, canvas.h};
  walnut::PerturbPixels(seed, tmp.data(), ew, eh, static_cast<size_t>(ew) * 4,
                        PixelOrder::kRGBA, region);
  for (int y = t; y < b; ++y)
    std::memcpy(out.at(l - sx, y - sy), &tmp[(static_cast<size_t>(y - t) * ew) * 4],
                static_cast<size_t>(r - l) * 4);
  return out;
}

void TestDeterministic() {
  Image a = MakeScene(97, 61, 1), b = a;
  PerturbFull(42, a);
  PerturbFull(42, b);
  EXPECT(a.px == b.px);
}

void TestSeedMatters() {
  const Image orig = MakeScene(97, 61, 2);
  Image a = orig, b = orig;
  PerturbFull(1, a);
  PerturbFull(2, b);
  EXPECT(a.px != orig.px);
  EXPECT(a.px != b.px);
}

void TestBoundsAndAlpha() {
  const Image orig = MakeScene(128, 80, 3);
  Image a = orig;
  PerturbFull(7, a);
  size_t changed = 0, candidates = 0;
  for (int y = 0; y < orig.h; ++y)
    for (int x = 0; x < orig.w; ++x) {
      const uint8_t* o = orig.at(x, y);
      const uint8_t* n = a.at(x, y);
      EXPECT(o[3] == n[3]);  // alpha untouched
      int channels = 0;
      for (int c = 0; c < 3; ++c) {
        EXPECT(std::abs(o[c] - n[c]) <= 1);
        channels += o[c] != n[c];
      }
      EXPECT(channels <= 1);
      if (o[3] == 0) EXPECT(channels == 0);  // transparent untouched
      changed += channels;
      const bool edge = o[3] != 0 &&
          ((x + 1 < orig.w && std::memcmp(o, orig.at(x + 1, y), 4) != 0) ||
           (y + 1 < orig.h && std::memcmp(o, orig.at(x, y + 1), 4) != 0));
      candidates += edge;
      if (!edge) EXPECT(channels == 0);  // solid areas untouched
    }
  // Roughly 1/8 of the candidates are modified.
  EXPECT(candidates > 500);
  EXPECT(changed > candidates / 16 && changed < candidates / 5);
}

void TestSolidFillUntouched() {
  Image img{64, 32, std::vector<uint8_t>(64 * 32 * 4)};
  for (size_t i = 0; i < img.px.size(); i += 4) {
    img.px[i] = 12; img.px[i + 1] = 200; img.px[i + 2] = 99; img.px[i + 3] = 255;
  }
  const Image orig = img;
  PerturbFull(9, img);
  EXPECT(img.px == orig.px);
}

void TestSubRectsMatchFullRead() {
  const Image canvas = MakeScene(73, 45, 4);
  Image full = canvas;
  PerturbFull(1234, full);
  std::mt19937 rng(5);
  for (int i = 0; i < 3000; ++i) {
    const int sx = static_cast<int>(rng() % 90) - 10;
    const int sy = static_cast<int>(rng() % 60) - 10;
    const int sw = 1 + static_cast<int>(rng() % 30);
    const int sh = 1 + static_cast<int>(rng() % 30);
    const Image part = ReadRect(1234, canvas, sx, sy, sw, sh);
    bool same = true;
    for (int y = 0; y < sh; ++y)
      for (int x = 0; x < sw; ++x) {
        const int cx = sx + x, cy = sy + y;
        const uint8_t zero[4] = {0, 0, 0, 0};
        const uint8_t* want = (cx >= 0 && cy >= 0 && cx < canvas.w && cy < canvas.h)
                                  ? full.at(cx, cy) : zero;
        same &= std::memcmp(part.at(x, y), want, 4) == 0;
      }
    EXPECT(same);
    if (!same) break;
  }
  // 1x1 reads, the classic consistency probe.
  bool same = true;
  for (int y = 0; y < canvas.h; ++y)
    for (int x = 0; x < canvas.w; ++x)
      same &= std::memcmp(ReadRect(1234, canvas, x, y, 1, 1).at(0, 0),
                          full.at(x, y), 4) == 0;
  EXPECT(same);
}

void TestBgraMatchesRgba() {
  const Image rgba = MakeScene(50, 40, 6);
  Image bgra = rgba;
  for (size_t i = 0; i < bgra.px.size(); i += 4) std::swap(bgra.px[i], bgra.px[i + 2]);
  Image a = rgba;
  PerturbFull(77, a);
  CanvasRegion region{0, 0, bgra.w, bgra.h};
  walnut::PerturbPixels(77, bgra.px.data(), bgra.w, bgra.h,
                        static_cast<size_t>(bgra.w) * 4, PixelOrder::kBGRA, region);
  for (size_t i = 0; i < bgra.px.size(); i += 4) std::swap(bgra.px[i], bgra.px[i + 2]);
  EXPECT(a.px == bgra.px);
}

void TestRowPaddingIgnored() {
  const Image img = MakeScene(31, 17, 8);
  Image a = img;
  PerturbFull(5, a);
  const size_t stride = 31 * 4 + 12;
  std::vector<uint8_t> padded(stride * 17, 0xAB);
  for (int y = 0; y < 17; ++y)
    std::memcpy(&padded[y * stride], img.at(0, y), 31 * 4);
  CanvasRegion region{0, 0, 31, 17};
  walnut::PerturbPixels(5, padded.data(), 31, 17, stride, PixelOrder::kRGBA, region);
  bool same = true;
  for (int y = 0; y < 17; ++y) {
    same &= std::memcmp(&padded[y * stride], a.at(0, y), 31 * 4) == 0;
    for (size_t k = 31 * 4; k < stride; ++k) same &= padded[y * stride + k] == 0xAB;
  }
  EXPECT(same);
}

void TestAudio() {
  EXPECT(walnut::PerturbAudioSample(1, 5, 0.0f) == 0.0f);
  EXPECT(std::isnan(walnut::PerturbAudioSample(1, 5, NAN)));
  EXPECT(std::isinf(walnut::PerturbAudioSample(1, 5, INFINITY)));
  const float v = 0.123456f;
  const float a = walnut::PerturbAudioSample(3, 100, v);
  EXPECT(a == walnut::PerturbAudioSample(3, 100, v));
  EXPECT(std::fabs(a - v) <= std::fabs(v) * 1.01e-6);
  int differs = 0;
  for (uint64_t i = 0; i < 1000; ++i)
    differs += walnut::PerturbAudioSample(3, i, v) != v;
  EXPECT(differs > 900);
}

void TestNoiseFactor() {
  for (uint64_t salt = 0; salt < 1000; ++salt) {
    const double f = walnut::NoiseFactor(99, salt, 0.0000015);
    EXPECT(f >= 1 - 0.0000015 && f <= 1 + 0.0000015);
  }
  EXPECT(walnut::NoiseFactor(1, 1, 0.01) == walnut::NoiseFactor(1, 1, 0.01));
  EXPECT(walnut::NoiseFactor(1, 1, 0.01) != walnut::NoiseFactor(2, 1, 0.01));
}

}  // namespace

int main() {
  RUN(TestDeterministic);
  RUN(TestSeedMatters);
  RUN(TestBoundsAndAlpha);
  RUN(TestSolidFillUntouched);
  RUN(TestSubRectsMatchFullRead);
  RUN(TestBgraMatchesRgba);
  RUN(TestRowPaddingIgnored);
  RUN(TestAudio);
  RUN(TestNoiseFactor);
  return FailureCount() == 0 ? 0 : 1;
}
