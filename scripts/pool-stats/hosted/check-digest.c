// Cross-check the platform adapter against the system library before running.
#include "linux-digest.h"
#include <string.h>
#undef SHA256

int main(void) {
    const unsigned char example[] = "ordinary regtest";
    unsigned char expected[SHA256_DIGEST_LENGTH], actual[SHA256_DIGEST_SIZE];
    if (!SHA256(example, sizeof(example), expected)) return 1;
    regtest_digest(example, sizeof(example), actual);
    return memcmp(expected, actual, sizeof(expected)) != 0;
}
