// Unit tests for third_party/walnut/walnut_fingerprint.h, compiled against the
// minimal //base shim in tests/shim. Extra arguments are fingerprint JSON
// files (e.g. fingerprint/examples/*.json) that must parse.
#include "third_party/walnut/walnut_fingerprint.h"

#include <cstdio>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <string>
#include <utility>

#include "test_util.h"

namespace {

constexpr char kFull[] = R"json({
  "seed": "18446744073709551615",
  "userAgent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36",
  "uaData": {"brand": "Google Chrome", "fullVersion": "156.0.8078.79",
             "platform": "Windows", "platformVersion": "19.0.0",
             "architecture": "x86", "bitness": "64", "model": "",
             "mobile": false, "wow64": false, "formFactors": ["Desktop"]},
  "navigator": {"platform": "Win32", "hardwareConcurrency": 8,
                "deviceMemory": 8, "maxTouchPoints": 0},
  "screen": {"width": 1920, "height": 1080, "availLeft": 0, "availTop": 0,
             "availWidth": 1920, "availHeight": 1032, "colorDepth": 24,
             "isExtended": false},
  "timezone": "Europe/Kyiv",
  "webgl": {"vendor": "Google Inc. (NVIDIA)",
            "renderer": "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002504) Direct3D11 vs_5_0 ps_5_0, D3D11)"},
  "webgpu": {"vendor": "nvidia", "architecture": "ampere", "device": "",
             "description": ""},
  "noise": {"canvas": true, "audio": true, "clientRects": false,
            "textMetrics": true},
  "fonts": ["Segoe UI", "Arial", "arial", "Times New Roman", "Consolas"],
  "speechVoices": [
    {"name": "Microsoft David - English (United States)", "lang": "en-US",
     "voiceURI": "Microsoft David - English (United States)",
     "localService": true, "default": true},
    {"name": "Google UK English Female", "lang": "en-GB", "localService": false},
    {"lang": "xx"}
  ],
  "battery": {"charging": true, "level": 1, "chargingTime": 0,
              "dischargingTime": -1},
  "keyboardLayout": "us",
  "diskSizeBytes": "512110190592",
  "jsHeapSizeLimit": 4294967296
})json";

void TestFullProfile() {
  std::optional<walnut::Fingerprint> fp = walnut::Parse(kFull);
  EXPECT(fp.has_value());
  if (!fp) return;
  EXPECT(fp->seed == 18446744073709551615ULL);
  EXPECT(fp->user_agent && fp->user_agent->find("Chrome/156.0.0.0") != std::string::npos);
  EXPECT(fp->ua_brand == "Google Chrome");
  EXPECT(fp->ua_full_version == "156.0.8078.79");
  EXPECT(fp->ua_platform == "Windows");
  EXPECT(fp->ua_platform_version == "19.0.0");
  EXPECT(fp->ua_architecture == "x86");
  EXPECT(fp->ua_bitness == "64");
  EXPECT(fp->ua_model == "");
  EXPECT(fp->ua_mobile == false);
  EXPECT(fp->ua_wow64 == false);
  EXPECT(fp->ua_form_factors && fp->ua_form_factors->size() == 1);
  EXPECT(fp->platform == "Win32");
  EXPECT(fp->hardware_concurrency == 8);
  EXPECT(fp->device_memory == 8.0f);
  EXPECT(fp->max_touch_points == 0);
  EXPECT(fp->hide_webdriver);
  EXPECT(fp->screen_width == 1920 && fp->screen_height == 1080);
  EXPECT(fp->avail_height == 1032 && fp->avail_left == 0);
  EXPECT(fp->color_depth == 24);
  EXPECT(fp->screen_is_extended == false);
  EXPECT(fp->timezone == "Europe/Kyiv");
  EXPECT(fp->webgl_vendor == "Google Inc. (NVIDIA)");
  EXPECT(fp->webgpu_architecture == "ampere");
  EXPECT(fp->canvas_noise && fp->audio_noise && fp->text_metrics_noise);
  EXPECT(!fp->client_rects_noise);
  // Lower-cased, sorted, de-duplicated.
  EXPECT(fp->fonts && fp->fonts->size() == 4);
  EXPECT(fp->fonts && fp->fonts->front() == "arial");
  EXPECT(fp->IsFontAllowed("Arial", false));
  EXPECT(fp->IsFontAllowed("SEGOE UI", false));
  EXPECT(!fp->IsFontAllowed("Comic Sans MS", false));
  EXPECT(fp->IsFontAllowed("Arial-BoldMT", true));       // PostScript name
  EXPECT(fp->IsFontAllowed("Segoe UI Semibold", true));  // full name
  EXPECT(!fp->IsFontAllowed("Arial-BoldMT", false));
  EXPECT(!fp->IsFontAllowed("Calibri", true));
  EXPECT(fp->speech_voices && fp->speech_voices->size() == 2);
  if (fp->speech_voices && fp->speech_voices->size() == 2) {
    EXPECT((*fp->speech_voices)[0].is_default);
    EXPECT(!(*fp->speech_voices)[1].local_service);
    EXPECT((*fp->speech_voices)[1].voice_uri == "Google UK English Female");
  }
  EXPECT(fp->battery_charging == true);
  EXPECT(fp->battery_level == 1.0);
  EXPECT(fp->battery_discharging_time == -1.0);
  EXPECT(fp->keyboard_layout == "us");
  EXPECT(fp->disk_size_bytes == 512110190592LL);
  EXPECT(fp->js_heap_size_limit == 4294967296LL);
}

void TestDefaultsAndSeeds() {
  std::optional<walnut::Fingerprint> fp = walnut::Parse("{}");
  EXPECT(fp.has_value());
  if (!fp) return;
  EXPECT(fp->seed == 0);
  EXPECT(fp->hide_webdriver);
  EXPECT(!fp->canvas_noise && !fp->audio_noise);
  EXPECT(!fp->fonts && fp->IsFontAllowed("anything", true));
  EXPECT(!fp->user_agent && !fp->timezone && !fp->speech_voices);

  fp = walnut::Parse(R"({"seed": "profile-abc", "navigator": {"hideWebdriver": false}})");
  EXPECT(fp && fp->seed == walnut::HashString("profile-abc"));
  EXPECT(fp && !fp->hide_webdriver);
  fp = walnut::Parse(R"({"seed": 12345})");
  EXPECT(fp && fp->seed == 12345);
  fp = walnut::Parse(R"({"fonts": []})");
  EXPECT(fp && fp->fonts && fp->fonts->empty());
  EXPECT(fp && !fp->IsFontAllowed("Arial", true));
}

void TestRejectsInvalid() {
  EXPECT(!walnut::Parse("").has_value());
  EXPECT(!walnut::Parse("[]").has_value());
  EXPECT(!walnut::Parse("{\"a\": }").has_value());
  EXPECT(!walnut::Parse("{} trailing").has_value());
}

void TestKeyboardLayout() {
  auto win = walnut::UsKeyboardLayout("Windows");
  EXPECT(win.size() == 48);
  auto find = [](const auto& map, const std::string& code) {
    for (const auto& [k, v] : map)
      if (k == code) return v;
    return std::string("<missing>");
  };
  EXPECT(find(win, "KeyQ") == "q");
  EXPECT(find(win, "Digit7") == "7");
  EXPECT(find(win, "Quote") == "'");
  EXPECT(find(win, "IntlBackslash") == "\\");
  EXPECT(find(walnut::UsKeyboardLayout("macOS"), "IntlBackslash") == "\xc2\xa7");
  EXPECT(find(walnut::UsKeyboardLayout("Linux"), "IntlBackslash") == "<");
}

void TestBrowserProcessFlow() {
  const std::string path =
      (std::filesystem::temp_directory_path() / "walnut_fingerprint_test.json")
          .string();
  {
    std::ofstream out(path, std::ios::binary);
    out << kFull;
  }
  base::CommandLine::InitForTest();
  base::CommandLine* cl = base::CommandLine::ForCurrentProcess();
  cl->AppendSwitchASCII(walnut::switches::kWalnutFingerprint, path);
  walnut::InitializeBrowserProcess();
  EXPECT(cl->HasSwitch(walnut::switches::kWalnutFingerprintData));
  std::string decoded;
  EXPECT(walnut::internal::Base64Decode(
      cl->GetSwitchValueASCII(walnut::switches::kWalnutFingerprintData), &decoded));
  EXPECT(decoded == kFull);
  const walnut::Fingerprint* fp = walnut::Get();
  EXPECT(fp != nullptr);
  EXPECT(fp && fp->timezone == "Europe/Kyiv");
  EXPECT(walnut::Get() == fp);  // parsed once
  std::remove(path.c_str());
}

// RFC 4648 section 10 vectors, a binary round trip and malformed input.
void TestBase64() {
  const std::pair<const char*, const char*> vectors[] = {
      {"", ""},         {"f", "Zg=="},         {"fo", "Zm8="},
      {"foo", "Zm9v"},   {"foob", "Zm9vYg=="},   {"fooba", "Zm9vYmE="},
      {"foobar", "Zm9vYmFy"},
  };
  for (const auto& [plain, encoded] : vectors) {
    EXPECT(walnut::internal::Base64Encode(plain) == encoded);
    std::string decoded = "stale";
    EXPECT(walnut::internal::Base64Decode(encoded, &decoded));
    EXPECT(decoded == plain);
  }
  std::string bytes;
  for (int i = 0; i < 256; ++i) {
    bytes.push_back(static_cast<char>(i));
  }
  std::string round_trip;
  EXPECT(walnut::internal::Base64Decode(walnut::internal::Base64Encode(bytes),
                                        &round_trip));
  EXPECT(round_trip == bytes);
  std::string ignored;
  for (const char* bad : {"Zg=", "Z===", "====", "=Zm9", "Zg==Zg==", "Zm9v!A==",
                          "Zm 9v", "Zm9\n"}) {
    EXPECT(!walnut::internal::Base64Decode(bad, &ignored));
  }
}

int g_example_failures = 0;
void TestExampleFiles(int argc, char** argv) {
  for (int i = 1; i < argc; ++i) {
    std::ifstream in(argv[i], std::ios::binary);
    std::string json((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
    std::optional<walnut::Fingerprint> fp = walnut::Parse(json);
    const bool ok = fp && fp->user_agent && fp->ua_platform && fp->platform &&
                    fp->screen_width && fp->timezone && fp->webgl_renderer &&
                    fp->seed != 0;
    if (!ok) {
      std::fprintf(stderr, "example %s: missing required fields\n", argv[i]);
      ++g_example_failures;
    }
    EXPECT(ok);
  }
}

void TestMobilePersona() {
  std::optional<walnut::Fingerprint> fp = walnut::Parse(R"({
    "userAgent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1",
    "navigator": {"platform": "iPhone", "vendor": "Apple Computer, Inc.", "maxTouchPoints": 5}
  })");
  EXPECT(fp.has_value());
  if (!fp) return;
  EXPECT(fp->vendor == "Apple Computer, Inc.");
  EXPECT(fp->platform == "iPhone");
  EXPECT(fp->max_touch_points == 5);
  EXPECT(!fp->ua_platform);
  std::optional<walnut::Fingerprint> plain = walnut::Parse("{}");
  EXPECT(plain && !plain->vendor);
}

}  // namespace

int main(int argc, char** argv) {
  RUN(TestFullProfile);
  RUN(TestDefaultsAndSeeds);
  RUN(TestRejectsInvalid);
  RUN(TestKeyboardLayout);
  RUN(TestBase64);
  RUN(TestBrowserProcessFlow);
  RUN(TestMobilePersona);
  TestExampleFiles(argc, argv);
  std::printf("%s example profiles (%d)\n", g_example_failures ? "FAIL" : "PASS", argc - 1);
  return FailureCount() == 0 ? 0 : 1;
}
