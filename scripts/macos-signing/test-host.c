// Launch the signed service with no inherited streams. Exercise only non-prompting preflight.
#include <assert.h>
#include <spawn.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;

// Simulate the public pin embedded in the release host by Cargo.
__attribute__((used)) static const char recorder_pin[] = RECORDER_PIN;

int main(int argc, char **argv) {
    assert(argc == 3);
    alarm(15);
    char dir[] = "/tmp/remoteai-capture-XXXXXX";
    assert(mkdtemp(dir));
    struct sockaddr_un address = {.sun_family = AF_UNIX, .sun_len = sizeof(address)};
    snprintf(address.sun_path, sizeof(address.sun_path), "%s/host", dir);
    int listener = socket(AF_UNIX, SOCK_STREAM, 0);
    assert(listener >= 0);
    assert(bind(listener, (struct sockaddr *)&address, sizeof(address)) == 0);
    assert(listen(listener, 1) == 0);
    char *args[] = {"/usr/bin/open", "-g", "-n", argv[1], "--args", "--connect", address.sun_path, NULL};
    pid_t launcher;
    int status;
    assert(posix_spawn(&launcher, args[0], NULL, NULL, args, environ) == 0);
    assert(waitpid(launcher, &status, 0) == launcher && WIFEXITED(status) && WEXITSTATUS(status) == 0);
    int client = accept(listener, NULL, NULL);
    unlink(address.sun_path);
    rmdir(dir);
    assert(client >= 0);
    int no_sigpipe = 1;
    assert(setsockopt(client, SOL_SOCKET, SO_NOSIGPIPE, &no_sigpipe, sizeof(no_sigpipe)) == 0);
    unsigned char response = 2;
    int sent = write(client, "\1", 1) == 1;
    ssize_t count = read(client, &response, 1);
    close(client);
    close(listener);
    if (strcmp(argv[2], "reject") == 0) {
        assert(count <= 0);
        puts("Unrelated signer received no recorder response.");
    } else {
        assert(sent && count == 1 && response <= 1);
        printf("Authenticated recorder preflight only, allowed=%d.\n", response);
    }
    return 0;
}
