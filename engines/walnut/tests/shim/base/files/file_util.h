// Minimal stand-in for //base/files/file_util.h.
#ifndef WALNUT_TEST_SHIM_BASE_FILES_FILE_UTIL_H_
#define WALNUT_TEST_SHIM_BASE_FILES_FILE_UTIL_H_

#include <fstream>
#include <iterator>
#include <string>

#include "base/files/file_path.h"

namespace base {

inline bool ReadFileToStringWithMaxSize(const FilePath& path,
                                        std::string* contents,
                                        size_t max_size) {
  std::ifstream in(path.value(), std::ios::binary);
  if (!in) {
    return false;
  }
  contents->assign(std::istreambuf_iterator<char>(in),
                   std::istreambuf_iterator<char>());
  return contents->size() <= max_size;
}

}  // namespace base

#endif  // WALNUT_TEST_SHIM_BASE_FILES_FILE_UTIL_H_
