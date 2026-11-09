// Minimal stand-in for //base/logging.h.
#ifndef WALNUT_TEST_SHIM_BASE_LOGGING_H_
#define WALNUT_TEST_SHIM_BASE_LOGGING_H_

#include <iostream>

namespace base {
struct LogMessage {
  ~LogMessage() { std::cerr << std::endl; }
  std::ostream& stream() { return std::cerr << "[log] "; }
};
}  // namespace base

#define LOG(severity) ::base::LogMessage().stream()

#endif  // WALNUT_TEST_SHIM_BASE_LOGGING_H_
