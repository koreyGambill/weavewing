import Foundation

func check(_ passed: Bool, _ message: String) {
  if !passed {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
  }
}

final class StubForward: ClosableForward, @unchecked Sendable {
  private let lock = NSLock()
  private var closedValue = false
  var closed: Bool { lock.withLock { closedValue } }
  func close() async { lock.withLock { closedValue = true } }
}

/// Lets a test hold a forward mid-start while it suspends or destroys the registry.
final class Gate: @unchecked Sendable {
  private let lock = NSLock()
  private var continuation: CheckedContinuation<Void, Never>?
  private var opened = false
  func wait() async {
    await withCheckedContinuation { continuation in
      let ready = lock.withLock {
        if opened { return true }
        self.continuation = continuation
        return false
      }
      if ready { continuation.resume() }
    }
  }
  func open() {
    let waiting = lock.withLock {
      opened = true
      defer { continuation = nil }
      return continuation
    }
    waiting?.resume()
  }
}

func opens(_ registry: TailcatForwardRegistry<StubForward>, _ forward: StubForward) async -> Bool {
  (try? await registry.open { (forward, 1234) }) != nil
}

// A suspended registry refuses forwards until it resumes.
do {
  let registry = TailcatForwardRegistry<StubForward>()
  let first = StubForward()
  check(await opens(registry, first), "a new registry opens a forward")
  await registry.suspend()
  check(first.closed, "suspend closes the open forward")
  check(!(await opens(registry, StubForward())), "a suspended registry refuses a forward")
  await registry.resume()
  check(await opens(registry, StubForward()), "a resumed registry opens a forward")
}

// A destroyed registry refuses forwards for good, even after a foreground resume.
do {
  let registry = TailcatForwardRegistry<StubForward>()
  let first = StubForward()
  check(await opens(registry, first), "a new registry opens a forward")
  await registry.destroy()
  check(first.closed, "destroy closes the open forward")
  await registry.resume()
  check(!(await opens(registry, StubForward())), "a destroyed registry refuses a forward")
}

// A forward still starting when the registry suspends closes as it finishes.
do {
  let registry = TailcatForwardRegistry<StubForward>()
  let starting = StubForward()
  let gate = Gate()
  let (started, startedSignal) = AsyncStream<Void>.makeStream()
  let opening = Task {
    try await registry.open {
      startedSignal.yield()
      await gate.wait()
      return (starting, 1234)
    }
  }
  for await _ in started { break }
  // The actor is free while a start is parked, so the suspend completes first.
  await registry.suspend()
  gate.open()
  if case .success = await opening.result {
    check(false, "a forward that finished starting after suspend must not open")
  }
  check(starting.closed, "a forward that finished starting after suspend is closed")
}

// Closing by id closes only that forward.
do {
  let registry = TailcatForwardRegistry<StubForward>()
  let kept = StubForward()
  let closed = StubForward()
  let keptId = try await registry.open { (kept, 1) }.id
  let closedId = try await registry.open { (closed, 2) }.id
  check(keptId != closedId, "each forward gets its own id")
  await registry.close(closedId)
  check(closed.closed && !kept.closed, "close(id) closes only that forward")
}

// The native check accepts exactly the addresses TAILCAT_ADDRESS_PATTERN accepts.
struct AddressCase: Decodable {
  let text: String
  let `repeat`: String?
  let times: Int?
  let valid: Bool
  var address: String { text + String(repeating: `repeat` ?? "", count: times ?? 0) }
}
struct AddressCases: Decodable { let cases: [AddressCase] }
let fixture = try JSONDecoder().decode(
  AddressCases.self, from: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])))
for item in fixture.cases {
  check(
    isTailcatAddress(item.address) == item.valid,
    "isTailcatAddress(\(item.address.prefix(24))… length \(item.address.count)) should be \(item.valid)")
}

print("tailcat registry and address tests passed")
