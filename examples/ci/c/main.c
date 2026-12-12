#include <stdio.h>

int main(void) {
    size_t lines = 0;
    int previous = '\n';
    int ch;
    while ((ch = getchar()) != EOF) {
        if (ch == '\n') {
            ++lines;
        }
        previous = ch;
    }
    if (ferror(stdin)) {
        return 1;
    }
    if (previous != '\n') {
        ++lines;
    }
    printf("%zu\n", lines);
    return 0;
}
