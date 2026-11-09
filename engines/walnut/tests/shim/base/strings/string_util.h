// Minimal stand-in for //base/strings/string_util.h.
#ifndef WALNUT_TEST_SHIM_BASE_STRINGS_STRING_UTIL_H_
#define WALNUT_TEST_SHIM_BASE_STRINGS_STRING_UTIL_H_

#include <string>
#include <string_view>

namespace base {

constexpr char ToLowerASCII(char c) {
  return (c >= 'A' && c <= 'Z') ? static_cast<char>(c + ('a' - 'A')) : c;
}

inline std::string ToLowerASCII(std::string_view s) {
  std::string out;
  out.reserve(s.size());
  for (char c : s) {
    out.push_back(ToLowerASCII(c));
  }
  return out;
}

}  // namespace base

#endif  // WALNUT_TEST_SHIM_BASE_STRINGS_STRING_UTIL_H_
