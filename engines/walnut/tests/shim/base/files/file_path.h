// Minimal stand-in for //base/files/file_path.h.
#ifndef WALNUT_TEST_SHIM_BASE_FILES_FILE_PATH_H_
#define WALNUT_TEST_SHIM_BASE_FILES_FILE_PATH_H_

#include <ostream>
#include <string>
#include <utility>

namespace base {

class FilePath {
 public:
  FilePath() = default;
  explicit FilePath(std::string path) : path_(std::move(path)) {}
  const std::string& value() const { return path_; }

 private:
  std::string path_;
};

inline std::ostream& operator<<(std::ostream& out, const FilePath& path) {
  return out << path.value();
}

}  // namespace base

#endif  // WALNUT_TEST_SHIM_BASE_FILES_FILE_PATH_H_
