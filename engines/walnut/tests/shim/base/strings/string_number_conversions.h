// Minimal stand-in for //base/strings/string_number_conversions.h.
#ifndef WALNUT_TEST_SHIM_BASE_STRINGS_STRING_NUMBER_CONVERSIONS_H_
#define WALNUT_TEST_SHIM_BASE_STRINGS_STRING_NUMBER_CONVERSIONS_H_

#include <stdint.h>

#include <charconv>
#include <string_view>

namespace base {

inline bool StringToInt64(std::string_view input, int64_t* output) {
  auto [ptr, ec] =
      std::from_chars(input.data(), input.data() + input.size(), *output);
  return ec == std::errc() && ptr == input.data() + input.size() &&
         !input.empty();
}

inline bool StringToUint64(std::string_view input, uint64_t* output) {
  if (input.empty() || input[0] == '-' || input[0] == '+') {
    return false;
  }
  auto [ptr, ec] =
      std::from_chars(input.data(), input.data() + input.size(), *output);
  return ec == std::errc() && ptr == input.data() + input.size();
}

}  // namespace base

#endif  // WALNUT_TEST_SHIM_BASE_STRINGS_STRING_NUMBER_CONVERSIONS_H_
