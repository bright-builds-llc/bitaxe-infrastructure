// Platform adapter for the pinned CPU-only regtest fixture. The worker and
// independent verifier consume the same standard SHA-256 digest as on macOS.
#include <nettle/sha2.h>
#include <openssl/sha.h>

static inline unsigned char *regtest_digest(const unsigned char *input, size_t size,
                                            unsigned char *output) {
    struct sha256_ctx context;
    sha256_init(&context);
    sha256_update(&context, size, input);
    sha256_digest(&context, SHA256_DIGEST_SIZE, output);
    return output;
}

#define SHA256 regtest_digest
