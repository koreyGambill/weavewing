import Foundation

func check(_ passed: Bool, _ message: String) {
  if !passed {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
  }
}

final class StubForward: ClosableForward, @unchecked Sendable {
  private let lock = NSLock()
  private var stoppedValue = false
  private var closedValue = false
  private let closeGate: Gate?
  init(closeGate: Gate? = nil) { self.closeGate = closeGate }
  var stopped: Bool { lock.withLock { stoppedValue } }
  var closed: Bool { lock.withLock { closedValue } }
  func stopAccepting() { lock.withLock { stoppedValue = true } }
  func close() async {
    await closeGate?.wait()
    lock.withLock { closedValue = true }
  }
}

/// Holds a start or a close until the test releases it.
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

typealias Registry = TailcatForwardRegistry<StubForward>

func opens(_ registry: Registry, _ forward: StubForward = StubForward()) async -> Bool {
  (try? await registry.open { (forward, 1234) }) != nil
}

/// Yields until `condition` holds, failing the test if it never does.
func eventually(_ message: String, _ condition: () -> Bool) async {
  for _ in 0..<10_000 {
    if condition() { return }
    await Task.yield()
  }
  check(false, message)
}

// A suspended registry refuses forwards until it resumes.
do {
  let registry = Registry()
  let first = StubForward()
  check(await opens(registry, first), "a new registry opens a forward")
  await registry.suspend().value
  check(first.closed, "suspend closes the open forward")
  check(!(await opens(registry)), "a suspended registry refuses a forward")
  registry.resume()
  check(await opens(registry), "a resumed registry opens a forward")
}

// Suspend stops every listener before it returns, and closes the forwards afterwards.
do {
  let registry = Registry()
  let gate = Gate()
  let slow = StubForward(closeGate: gate)
  let quick = StubForward()
  check(await opens(registry, slow), "the slow forward opens")
  check(await opens(registry, quick), "the quick forward opens")
  let closing = registry.suspend()
  check(slow.stopped && quick.stopped, "suspend stops both listeners before it returns")
  await eventually("one forward closes while another is still closing") { quick.closed }
  check(!slow.closed, "the slow forward is still closing")
  gate.open()
  await closing.value
  check(slow.closed, "the slow forward finishes closing")
}

// The grace can run out between willEnterForeground and didBecomeActive; both resume.
do {
  let registry = Registry()
  registry.resume()  // willEnterForeground
  registry.suspend()  // the grace runs out
  registry.resume()  // didBecomeActive
  check(await opens(registry), "a forward opens after expiry between the foreground signals")
}

// Destroy refuses at once and for good, even after a foreground resume.
do {
  let registry = Registry()
  let first = StubForward()
  check(await opens(registry, first), "a new registry opens a forward")
  registry.destroy()
  check(first.stopped, "destroy stops the open forward before it returns")
  check(!(await opens(registry)), "a destroyed registry refuses a forward")
  registry.resume()
  check(!(await opens(registry)), "a destroyed registry stays closed after resume")
}

// A forward still starting when the registry suspends closes as it finishes.
do {
  let registry = Registry()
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
  registry.suspend()
  gate.open()
  if case .success = await opening.result {
    check(false, "a forward that finished starting after suspend must not open")
  }
  check(starting.stopped && starting.closed, "a forward that finished starting after suspend is closed")
}

// Closing by id closes only that forward.
do {
  let registry = Registry()
  let kept = StubForward()
  let closed = StubForward()
  let keptId = try await registry.open { (kept, 1) }.id
  let closedId = try await registry.open { (closed, 2) }.id
  check(keptId != closedId, "each forward gets its own id")
  await registry.close(closedId)
  check(closed.closed && !kept.closed, "close(id) closes only that forward")
}

// close(id) stops the listener as it removes the forward, before the slow teardown ends, so a
// suspend in between finds nothing left accepting.
do {
  let registry = Registry()
  let gate = Gate()
  let forward = StubForward(closeGate: gate)
  let id = try await registry.open { (forward, 1) }.id
  let closing = Task { await registry.close(id) }
  await eventually("close(id) stops the listener before its teardown finishes") { forward.stopped }
  check(!forward.closed, "the teardown is still running")
  gate.open()
  await closing.value
  check(forward.closed, "the teardown finishes")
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
