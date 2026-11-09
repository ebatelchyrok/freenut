// Minimal stand-in for //base/no_destructor.h.
#ifndef WALNUT_TEST_SHIM_BASE_NO_DESTRUCTOR_H_
#define WALNUT_TEST_SHIM_BASE_NO_DESTRUCTOR_H_

#include <utility>

namespace base {

template <typename T>
class NoDestructor {
 public:
  template <typename... Args>
  explicit NoDestructor(Args&&... args)
      : value_(new T(std::forward<Args>(args)...)) {}
  const T& operator*() const { return *value_; }
  const T* operator->() const { return value_; }
  T* get() { return value_; }

 private:
  T* value_;  // Intentionally leaked, like the real NoDestructor.
};

}  // namespace base

#endif  // WALNUT_TEST_SHIM_BASE_NO_DESTRUCTOR_H_
