// Minimal stand-in for //base/values.h, only what third_party/walnut uses.
// Test-only: lets the header-only Walnut library be unit tested without a
// Chromium checkout. Semantics follow Chromium (FindDouble accepts ints).
#ifndef WALNUT_TEST_SHIM_BASE_VALUES_H_
#define WALNUT_TEST_SHIM_BASE_VALUES_H_

#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace base {

class Value;
using ListValue = std::vector<Value>;

class DictValue {
 public:
  const Value* Find(std::string_view key) const;
  const std::string* FindString(std::string_view key) const;
  std::optional<double> FindDouble(std::string_view key) const;
  std::optional<bool> FindBool(std::string_view key) const;
  const DictValue* FindDict(std::string_view key) const;
  const ListValue* FindList(std::string_view key) const;
  void Set(std::string key, Value value);

 private:
  std::vector<std::pair<std::string, Value>> entries_;
};

class Value {
 public:
  enum class Type { kNone, kBool, kNumber, kString, kDict, kList };
  Value() = default;
  explicit Value(bool b) : type_(Type::kBool), bool_(b) {}
  explicit Value(double d) : type_(Type::kNumber), number_(d) {}
  explicit Value(std::string s) : type_(Type::kString), string_(std::move(s)) {}
  explicit Value(DictValue d) : type_(Type::kDict), dict_(std::move(d)) {}
  explicit Value(ListValue l) : type_(Type::kList), list_(std::move(l)) {}

  bool is_string() const { return type_ == Type::kString; }
  bool is_bool() const { return type_ == Type::kBool; }
  bool is_number() const { return type_ == Type::kNumber; }
  const std::string& GetString() const { return string_; }
  bool GetBool() const { return bool_; }
  double GetNumber() const { return number_; }
  const DictValue* GetIfDict() const {
    return type_ == Type::kDict ? &dict_ : nullptr;
  }
  const ListValue* GetIfList() const {
    return type_ == Type::kList ? &list_ : nullptr;
  }

 private:
  Type type_ = Type::kNone;
  bool bool_ = false;
  double number_ = 0;
  std::string string_;
  DictValue dict_;
  ListValue list_;
};

inline const Value* DictValue::Find(std::string_view key) const {
  for (const auto& [k, v] : entries_) {
    if (k == key) {
      return &v;
    }
  }
  return nullptr;
}
inline const std::string* DictValue::FindString(std::string_view key) const {
  const Value* v = Find(key);
  return v && v->is_string() ? &v->GetString() : nullptr;
}
inline std::optional<double> DictValue::FindDouble(std::string_view key) const {
  const Value* v = Find(key);
  if (v && v->is_number()) {
    return v->GetNumber();
  }
  return std::nullopt;
}
inline std::optional<bool> DictValue::FindBool(std::string_view key) const {
  const Value* v = Find(key);
  if (v && v->is_bool()) {
    return v->GetBool();
  }
  return std::nullopt;
}
inline const DictValue* DictValue::FindDict(std::string_view key) const {
  const Value* v = Find(key);
  return v ? v->GetIfDict() : nullptr;
}
inline const ListValue* DictValue::FindList(std::string_view key) const {
  const Value* v = Find(key);
  return v ? v->GetIfList() : nullptr;
}
inline void DictValue::Set(std::string key, Value value) {
  for (auto& [k, v] : entries_) {
    if (k == key) {
      v = std::move(value);
      return;
    }
  }
  entries_.emplace_back(std::move(key), std::move(value));
}

}  // namespace base

#endif  // WALNUT_TEST_SHIM_BASE_VALUES_H_
