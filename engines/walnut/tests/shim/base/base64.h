// Minimal stand-in for //base/base64.h.
#ifndef WALNUT_TEST_SHIM_BASE_BASE64_H_
#define WALNUT_TEST_SHIM_BASE_BASE64_H_

#include <stdint.h>

#include <string>
#include <string_view>

namespace base {

inline constexpr char kBase64Chars[] =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

inline std::string Base64Encode(std::string_view input) {
  std::string out;
  size_t i = 0;
  for (; i + 2 < input.size(); i += 3) {
    uint32_t n = (static_cast<uint8_t>(input[i]) << 16) |
                 (static_cast<uint8_t>(input[i + 1]) << 8) |
                 static_cast<uint8_t>(input[i + 2]);
    out += kBase64Chars[(n >> 18) & 63];
    out += kBase64Chars[(n >> 12) & 63];
    out += kBase64Chars[(n >> 6) & 63];
    out += kBase64Chars[n & 63];
  }
  if (i + 1 == input.size()) {
    uint32_t n = static_cast<uint8_t>(input[i]) << 16;
    out += kBase64Chars[(n >> 18) & 63];
    out += kBase64Chars[(n >> 12) & 63];
    out += "==";
  } else if (i + 2 == input.size()) {
    uint32_t n = (static_cast<uint8_t>(input[i]) << 16) |
                 (static_cast<uint8_t>(input[i + 1]) << 8);
    out += kBase64Chars[(n >> 18) & 63];
    out += kBase64Chars[(n >> 12) & 63];
    out += kBase64Chars[(n >> 6) & 63];
    out += '=';
  }
  return out;
}

inline bool Base64Decode(std::string_view input, std::string* output) {
  if (input.size() % 4 != 0) {
    return false;
  }
  std::string out;
  uint32_t buffer = 0;
  int bits = 0;
  size_t padding = 0;
  for (size_t i = 0; i < input.size(); ++i) {
    const char c = input[i];
    if (c == '=') {
      if (i + 2 < input.size()) {
        return false;
      }
      ++padding;
      continue;
    }
    if (padding) {
      return false;
    }
    const std::string_view chars(kBase64Chars);
    const size_t index = chars.find(c);
    if (index == std::string_view::npos) {
      return false;
    }
    buffer = (buffer << 6) | static_cast<uint32_t>(index);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push_back(static_cast<char>((buffer >> bits) & 0xff));
    }
  }
  *output = out;
  return true;
}

}  // namespace base

#endif  // WALNUT_TEST_SHIM_BASE_BASE64_H_
