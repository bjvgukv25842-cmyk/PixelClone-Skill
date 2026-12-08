#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <linux/landlock.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/prctl.h>
#include <linux/seccomp.h>
#include <stddef.h>
#include <sys/socket.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <unistd.h>

#define READ_ACCESS (LANDLOCK_ACCESS_FS_EXECUTE | LANDLOCK_ACCESS_FS_READ_FILE | LANDLOCK_ACCESS_FS_READ_DIR)
#define WRITE_ACCESS (LANDLOCK_ACCESS_FS_WRITE_FILE | LANDLOCK_ACCESS_FS_REMOVE_DIR | LANDLOCK_ACCESS_FS_REMOVE_FILE | LANDLOCK_ACCESS_FS_MAKE_DIR | LANDLOCK_ACCESS_FS_MAKE_REG | LANDLOCK_ACCESS_FS_MAKE_SOCK | LANDLOCK_ACCESS_FS_MAKE_FIFO | LANDLOCK_ACCESS_FS_MAKE_SYM)

static void fail(const char *action) {
  fprintf(stderr, "landlock-run: %s: %s\n", action, strerror(errno));
  exit(1);
}

static void add_path(int ruleset, const char *path, unsigned long long access) {
  if (path[0] != '/') {
    fprintf(stderr, "landlock-run: path must be absolute: %s\n", path);
    exit(2);
  }
  int fd = open(path, O_PATH | O_CLOEXEC);
  if (fd < 0) fail(path);
  struct stat info;
  if (fstat(fd, &info) < 0) fail(path);
  if (!S_ISDIR(info.st_mode)) access &= ~LANDLOCK_ACCESS_FS_READ_DIR;
  struct landlock_path_beneath_attr rule = {
    .allowed_access = access,
    .parent_fd = fd
  };
  if (syscall(__NR_landlock_add_rule, ruleset, LANDLOCK_RULE_PATH_BENEATH, &rule, 0) < 0) fail(path);
  close(fd);
}

static void deny_network_sockets(void) {
  struct sock_filter instructions[] = {
    BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, arch)),
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, AUDIT_ARCH_X86_64, 1, 0),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_KILL_PROCESS),
    BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, nr)),
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, __NR_io_uring_setup, 0, 1),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM),
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, __NR_socket, 1, 0),
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, __NR_socketpair, 0, 4),
    BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args[0])),
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, AF_UNIX, 1, 0),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW)
  };
  struct sock_fprog filter = {
    .len = sizeof(instructions) / sizeof(instructions[0]),
    .filter = instructions
  };
  if (prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, &filter) < 0) fail("deny network sockets");
}

int main(int argc, char **argv) {
  if (argc < 4) {
    fprintf(stderr, "Usage: landlock-run [--ro ABS_PATH | --rw ABS_PATH]... -- COMMAND [ARG...]\n");
    return 2;
  }
  int abi = syscall(__NR_landlock_create_ruleset, NULL, 0, LANDLOCK_CREATE_RULESET_VERSION);
  if (abi < 1) fail("Landlock ABI unavailable");
  struct landlock_ruleset_attr rules = { .handled_access_fs = READ_ACCESS | WRITE_ACCESS };
  int ruleset = syscall(__NR_landlock_create_ruleset, &rules, sizeof(rules), 0);
  if (ruleset < 0) fail("create ruleset");

  int i = 1;
  int paths = 0;
  int offline = 0;
  for (; i < argc && strcmp(argv[i], "--"); i += 2) {
    if (!strcmp(argv[i], "--offline")) {
      offline = 1;
      i--;
      continue;
    }
    if (i + 1 >= argc) return 2;
    unsigned long long access;
    if (!strcmp(argv[i], "--ro")) access = READ_ACCESS;
    else if (!strcmp(argv[i], "--rw")) access = READ_ACCESS | WRITE_ACCESS;
    else {
      fprintf(stderr, "landlock-run: unknown option %s\n", argv[i]);
      return 2;
    }
    add_path(ruleset, argv[i + 1], access);
    paths++;
  }
  if (!paths || i >= argc - 1 || strcmp(argv[i], "--")) {
    fprintf(stderr, "landlock-run: missing path rules or command\n");
    return 2;
  }
  if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) < 0) fail("set no_new_privs");
  if (syscall(__NR_landlock_restrict_self, ruleset, 0) < 0) fail("restrict process");
  close(ruleset);
  if (offline) deny_network_sockets();
  execvp(argv[i + 1], &argv[i + 1]);
  fail(argv[i + 1]);
}
