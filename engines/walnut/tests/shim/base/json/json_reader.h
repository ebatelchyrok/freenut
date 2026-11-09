// Minimal stand-in for //base/json/json_reader.h (strict RFC 8259 subset).
#ifndef WALNUT_TEST_SHIM_BASE_JSON_JSON_READER_H_
#define WALNUT_TEST_SHIM_BASE_JSON_JSON_READER_H_

#include <stdint.h>
#include <stdlib.h>

#include <optional>
#include <string>
#include <string_view>

#include "base/values.h"

namespace base {

enum JSONParserOptions { JSON_PARSE_RFC = 0 };

class JSONReader {
 public:
  static std::optional<DictValue> ReadDict(std::string_view json, int) {
    JSONReader reader(json);
    std::optional<Value> value = reader.ParseValue(0);
    reader.SkipWhitespace();
    if (!value || reader.pos_ != json.size() || !value->GetIfDict()) {
      return std::nullopt;
    }
    return *value->GetIfDict();
  }

 private:
  explicit JSONReader(std::string_view json) : json_(json) {}

  void SkipWhitespace() {
    while (pos_ < json_.size() &&
           (json_[pos_] == ' ' || json_[pos_] == '\n' || json_[pos_] == '\r' ||
            json_[pos_] == '\t')) {
      ++pos_;
    }
  }
  bool Consume(std::string_view token) {
    if (json_.substr(pos_, token.size()) == token) {
      pos_ += token.size();
      return true;
    }
    return false;
  }
  static void AppendUtf8(std::string& out, uint32_t cp) {
    if (cp < 0x80) {
      out.push_back(static_cast<char>(cp));
    } else if (cp < 0x800) {
      out.push_back(static_cast<char>(0xc0 | (cp >> 6)));
      out.push_back(static_cast<char>(0x80 | (cp & 0x3f)));
    } else if (cp < 0x10000) {
      out.push_back(static_cast<char>(0xe0 | (cp >> 12)));
      out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3f)));
      out.push_back(static_cast<char>(0x80 | (cp & 0x3f)));
    } else {
      out.push_back(static_cast<char>(0xf0 | (cp >> 18)));
      out.push_back(static_cast<char>(0x80 | ((cp >> 12) & 0x3f)));
      out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3f)));
      out.push_back(static_cast<char>(0x80 | (cp & 0x3f)));
    }
  }
  std::optional<uint32_t> Hex4() {
    if (pos_ + 4 > json_.size()) {
      return std::nullopt;
    }
    uint32_t v = 0;
    for (int i = 0; i < 4; ++i) {
      char c = json_[pos_++];
      v <<= 4;
      if (c >= '0' && c <= '9') {
        v |= c - '0';
      } else if (c >= 'a' && c <= 'f') {
        v |= c - 'a' + 10;
      } else if (c >= 'A' && c <= 'F') {
        v |= c - 'A' + 10;
      } else {
        return std::nullopt;
      }
    }
    return v;
  }
  std::optional<std::string> ParseString() {
    if (!Consume("\"")) {
      return std::nullopt;
    }
    std::string out;
    while (pos_ < json_.size()) {
      char c = json_[pos_++];
      if (c == '"') {
        return out;
      }
      if (static_cast<unsigned char>(c) < 0x20) {
        return std::nullopt;
      }
      if (c != '\\') {
        out.push_back(c);
        continue;
      }
      if (pos_ >= json_.size()) {
        return std::nullopt;
      }
      char e = json_[pos_++];
      switch (e) {
        case '"': out.push_back('"'); break;
        case '\\': out.push_back('\\'); break;
        case '/': out.push_back('/'); break;
        case 'b': out.push_back('\b'); break;
        case 'f': out.push_back('\f'); break;
        case 'n': out.push_back('\n'); break;
        case 'r': out.push_back('\r'); break;
        case 't': out.push_back('\t'); break;
        case 'u': {
          std::optional<uint32_t> cp = Hex4();
          if (!cp) {
            return std::nullopt;
          }
          if (*cp >= 0xd800 && *cp < 0xdc00 && Consume("\\u")) {
            std::optional<uint32_t> lo = Hex4();
            if (!lo || *lo < 0xdc00 || *lo > 0xdfff) {
              return std::nullopt;
            }
            *cp = 0x10000 + ((*cp - 0xd800) << 10) + (*lo - 0xdc00);
          }
          AppendUtf8(out, *cp);
          break;
        }
        default:
          return std::nullopt;
      }
    }
    return std::nullopt;
  }
  std::optional<Value> ParseValue(int depth) {
    if (depth > 64) {
      return std::nullopt;
    }
    SkipWhitespace();
    if (pos_ >= json_.size()) {
      return std::nullopt;
    }
    char c = json_[pos_];
    if (c == '{') {
      ++pos_;
      DictValue dict;
      SkipWhitespace();
      if (Consume("}")) {
        return Value(std::move(dict));
      }
      while (true) {
        SkipWhitespace();
        std::optional<std::string> key = ParseString();
        SkipWhitespace();
        if (!key || !Consume(":")) {
          return std::nullopt;
        }
        std::optional<Value> v = ParseValue(depth + 1);
        if (!v) {
          return std::nullopt;
        }
        dict.Set(std::move(*key), std::move(*v));
        SkipWhitespace();
        if (Consume("}")) {
          return Value(std::move(dict));
        }
        if (!Consume(",")) {
          return std::nullopt;
        }
      }
    }
    if (c == '[') {
      ++pos_;
      ListValue list;
      SkipWhitespace();
      if (Consume("]")) {
        return Value(std::move(list));
      }
      while (true) {
        std::optional<Value> v = ParseValue(depth + 1);
        if (!v) {
          return std::nullopt;
        }
        list.push_back(std::move(*v));
        SkipWhitespace();
        if (Consume("]")) {
          return Value(std::move(list));
        }
        if (!Consume(",")) {
          return std::nullopt;
        }
      }
    }
    if (c == '"') {
      std::optional<std::string> s = ParseString();
      if (!s) {
        return std::nullopt;
      }
      return Value(std::move(*s));
    }
    if (Consume("true")) {
      return Value(true);
    }
    if (Consume("false")) {
      return Value(false);
    }
    if (Consume("null")) {
      return Value();
    }
    const std::string rest(json_.substr(pos_, 64));
    char* end = nullptr;
    double d = strtod(rest.c_str(), &end);
    if (end == rest.c_str()) {
      return std::nullopt;
    }
    pos_ += static_cast<size_t>(end - rest.c_str());
    return Value(d);
  }

  std::string_view json_;
  size_t pos_ = 0;
};

}  // namespace base

#endif  // WALNUT_TEST_SHIM_BASE_JSON_JSON_READER_H_
