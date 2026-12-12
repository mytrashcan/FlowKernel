#include <iostream>
#include <string>
#include <unordered_set>

int main() {
    std::unordered_set<std::string> words;
    for (std::string word; std::cin >> word;) {
        words.insert(word);
    }
    if (std::cin.bad()) {
        return 1;
    }
    std::cout << words.size() << '\n';
}
