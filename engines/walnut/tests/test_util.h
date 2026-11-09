// Tiny test helpers shared by the Walnut unit tests.
#ifndef WALNUT_TESTS_TEST_UTIL_H_
#define WALNUT_TESTS_TEST_UTIL_H_

#include <cstdio>
#include <cstdlib>

inline int& FailureCount() {
  static int failures = 0;
  return failures;
}

#define EXPECT(cond)                                                    \
  do {                                                                  \
    if (!(cond)) {                                                      \
      std::fprintf(stderr, "%s:%d: EXPECT failed: %s\n", __FILE__,      \
                   __LINE__, #cond);                                    \
      ++FailureCount();                                                 \
    }                                                                   \
  } while (0)

#define RUN(test)                                \
  do {                                           \
    const int before = FailureCount();           \
    test();                                      \
    std::printf("%s %s\n",                       \
                FailureCount() == before ? "PASS" : "FAIL", #test); \
  } while (0)

#endif  // WALNUT_TESTS_TEST_UTIL_H_
