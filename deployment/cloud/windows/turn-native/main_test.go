package main

import (
	"github.com/pion/turn/v5"
	"net"
	"sync"
	"testing"
)

func TestPeerIsolation(t *testing.T) {
	for _, s := range []string{"0.1.2.3", "10.0.0.1", "100.64.0.1", "127.0.0.1", "169.254.169.254", "172.23.96.1", "192.168.1.1", "224.0.0.1", "255.255.255.255", "::1", "fe80::1", "fc00::1"} {
		if allowPeer(nil, net.ParseIP(s)) {
			t.Errorf("private/reserved peer permitted: %s", s)
		}
	}
	for _, s := range []string{"1.1.1.1", "106.13.201.194"} {
		if !allowPeer(nil, net.ParseIP(s)) {
			t.Errorf("public peer rejected: %s", s)
		}
	}
}
func TestConcurrentAllocationBound(t *testing.T) {
	g := &boundedRelay{}
	var wg sync.WaitGroup
	for i := 0; i < 100; i++ {
		wg.Add(1)
		go func() { defer wg.Done(); g.reserve() }()
	}
	wg.Wait()
	if g.active != 4 {
		t.Fatalf("quota=%d", g.active)
	}
	for i := 0; i < 4; i++ {
		g.release()
	}
	if !g.reserve() {
		t.Fatal("closed allocations did not release quota")
	}
}
func TestRequestedPortBound(t *testing.T) {
	g := &boundedRelay{}
	for _, p := range []int{22, 80, 3478, 49159, 49200, 65535} {
		if _, _, e := g.AllocatePacketConn(turn.AllocateListenerConfig{RequestedPort: p}); e == nil {
			t.Fatalf("out-of-range port accepted: %d", p)
		}
	}
}
