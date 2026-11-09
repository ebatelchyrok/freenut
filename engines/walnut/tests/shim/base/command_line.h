// Minimal stand-in for //base/command_line.h.
#ifndef WALNUT_TEST_SHIM_BASE_COMMAND_LINE_H_
#define WALNUT_TEST_SHIM_BASE_COMMAND_LINE_H_

#include <map>
#include <string>
#include <string_view>

#include "base/files/file_path.h"

namespace base {

class CommandLine {
 public:
  static CommandLine*& Current() {
    static CommandLine* current = nullptr;
    return current;
  }
  static bool InitializedForCurrentProcess() { return Current() != nullptr; }
  static CommandLine* ForCurrentProcess() { return Current(); }
  // Test helper.
  static void InitForTest() { Current() = new CommandLine(); }

  bool HasSwitch(std::string_view name) const {
    return switches_.find(name) != switches_.end();
  }
  std::string GetSwitchValueASCII(std::string_view name) const {
    auto it = switches_.find(name);
    return it == switches_.end() ? std::string() : it->second;
  }
  FilePath GetSwitchValuePath(std::string_view name) const {
    return FilePath(GetSwitchValueASCII(name));
  }
  void AppendSwitchASCII(std::string_view name, std::string_view value) {
    switches_[std::string(name)] = std::string(value);
  }

 private:
  std::map<std::string, std::string, std::less<>> switches_;
};

}  // namespace base

#endif  // WALNUT_TEST_SHIM_BASE_COMMAND_LINE_H_
