// How likely is it that a moment of speech begins with the assistant's name? Offline (whisper.cpp).
// One long-lived process: the model stays loaded.
//
//   name-spotter <model.bin> <threads> <audio context> <prompt> <name> [<name>...]
//   stdin:  int32 number of samples (little-endian), then that many int16 samples, 16 kHz mono; repeat
//   stdout: "ready", then one line per request: for each name the mean log-probability of its tokens as the first words
//           (0 = certain, -10 = no), and what Whisper would write first
//
// Asking for the odds of the name rather than for a transcript is what makes this work with a small model: with an
// accent or an echo it often writes "that means" or "Davis", with "Jarvis" a close second.
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <string>
#include <vector>

#include "whisper.h"

int main(int argc, char ** argv) {
    if (argc < 6) return 2;
    whisper_log_set([](ggml_log_level, const char *, void *) {}, nullptr);
    whisper_context_params cp = whisper_context_default_params();
    cp.use_gpu = false;
    whisper_context * ctx = whisper_init_from_file_with_params(argv[1], cp);
    if (!ctx) { fprintf(stderr, "name-spotter: cannot load the model\n"); return 1; }
    const int threads = atoi(argv[2]);
    const int vocab = whisper_n_vocab(ctx);
    auto tokens = [&](const char * s) {
        std::vector<whisper_token> t(64);
        t.resize(std::max(0, whisper_tokenize(ctx, s, t.data(), (int) t.size())));
        return t;
    };
    // <previous text> prompt <start> <no timestamps>: what a transcript would follow.
    // An empty prompt means none at all.
    std::vector<whisper_token> head;
    if (*argv[4]) head.push_back(whisper_token_prev(ctx));
    for (auto t : tokens(argv[4])) head.push_back(t);
    head.push_back(whisper_token_sot(ctx));
    head.push_back(whisper_token_not(ctx));
    std::vector<std::vector<whisper_token>> names;
    for (int i = 5; i < argc; i++) names.push_back(tokens(argv[i]));

    puts("ready");
    fflush(stdout);
    int32_t n;
    while (fread(&n, sizeof n, 1, stdin) == 1) {
        if (n <= 0 || n > 16000 * 30) return 3;
        std::vector<int16_t> pcm(n);
        if (fread(pcm.data(), 2, n, stdin) != (size_t) n) break;
        std::vector<float> f(std::max(n, 16000 * 11 / 10), 0.0f); // whisper wants at least a second
        for (int i = 0; i < n; i++) f[i] = pcm[i] / 32768.0f;
        // Runs the encoder with a short audio context, which only whisper_full can set; its own text is cut to a token.
        whisper_full_params p = whisper_full_default_params(WHISPER_SAMPLING_GREEDY);
        p.n_threads = threads;
        p.audio_ctx = atoi(argv[3]);
        p.language = "en";
        p.no_context = p.no_timestamps = p.single_segment = true;
        p.max_tokens = 1;
        p.temperature_inc = 0.0f;
        p.greedy.best_of = 1;
        p.print_progress = p.print_realtime = p.print_timestamps = p.print_special = false;
        if (whisper_full(ctx, p, f.data(), (int) f.size()) != 0) return 4;

        std::vector<float> logp(vocab);
        // One row per token decoded; only the last row is filled in.
        auto read = [&](size_t decoded) {
            const float * l = whisper_get_logits(ctx) + (decoded - 1) * vocab;
            float top = *std::max_element(l, l + vocab);
            double sum = 0;
            for (int i = 0; i < vocab; i++) sum += std::exp((double) l[i] - top);
            for (int i = 0; i < vocab; i++) logp[i] = l[i] - top - (float) std::log(sum);
        };
        // The head once; each name then branches off it (decoding at a position drops whatever came after it).
        if (whisper_decode(ctx, head.data(), (int) head.size(), 0, threads) != 0) return 4;
        read(head.size());
        const std::vector<float> start = logp;
        std::string line;
        std::string best = whisper_token_to_str(ctx, (whisper_token) (std::max_element(start.begin(), start.end()) - start.begin()));
        for (auto & name : names) {
            double score = 0;
            for (size_t i = 0; i < name.size(); i++) {
                score += i == 0 ? start[name[i]] : logp[name[i]];
                if (i + 1 == name.size()) break;
                if (whisper_decode(ctx, &name[i], 1, (int) (head.size() + i), threads) != 0) return 4;
                read(1);
            }
            char b[32];
            snprintf(b, sizeof b, "%.2f ", score / name.size());
            line += b;
        }
        std::replace(best.begin(), best.end(), '\n', ' ');
        puts((line + "|" + best).c_str());
        fflush(stdout);
    }
    whisper_free(ctx);
    return 0;
}
