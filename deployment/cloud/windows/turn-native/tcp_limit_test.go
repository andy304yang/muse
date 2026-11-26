package main

import (
	"net"
	"testing"
	"time"
)

func TestTCPAdmissionCap(t *testing.T) {
	raw, e := net.Listen("tcp4", "127.0.0.1:0")
	if e != nil {
		t.Fatal(e)
	}
	l := newBoundedListener(raw, 32, time.Second)
	defer l.Close()
	accepted := make(chan net.Conn, 34)
	go func() {
		for {
			c, e := l.Accept()
			if e != nil {
				return
			}
			accepted <- c
		}
	}()
	var clients, servers []net.Conn
	defer func() {
		for _, c := range clients {
			c.Close()
		}
		for _, c := range servers {
			c.Close()
		}
	}()
	for i := 0; i < 32; i++ {
		c, e := net.Dial("tcp4", raw.Addr().String())
		if e != nil {
			t.Fatal(e)
		}
		clients = append(clients, c)
		select {
		case s := <-accepted:
			servers = append(servers, s)
		case <-time.After(time.Second):
			t.Fatal("connection within bound rejected")
		}
	}
	extra, e := net.Dial("tcp4", raw.Addr().String())
	if e != nil {
		t.Fatal(e)
	}
	defer extra.Close()
	extra.SetReadDeadline(time.Now().Add(time.Second))
	if _, e = extra.Read(make([]byte, 1)); e == nil {
		t.Fatal("33rd connection not closed")
	} else if n, ok := e.(net.Error); ok && n.Timeout() {
		t.Fatal("33rd connection remained open")
	}
	servers[0].Close()
	c, e := net.Dial("tcp4", raw.Addr().String())
	if e != nil {
		t.Fatal(e)
	}
	clients = append(clients, c)
	select {
	case s := <-accepted:
		servers = append(servers, s)
	case <-time.After(time.Second):
		t.Fatal("closed connection did not free slot")
	}
}
func TestTCPReadIdleTimeout(t *testing.T) {
	a, b := net.Pipe()
	defer b.Close()
	slots := make(chan struct{}, 1)
	slots <- struct{}{}
	c := &deadlineConn{Conn: a, slots: slots, idle: 30 * time.Millisecond}
	defer c.Close()
	_, e := c.Read(make([]byte, 1))
	n, ok := e.(net.Error)
	if !ok || !n.Timeout() {
		t.Fatalf("expected idle timeout, got %v", e)
	}
}
