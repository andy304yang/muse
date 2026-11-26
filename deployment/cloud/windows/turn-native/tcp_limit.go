package main

import (
	"net"
	"sync"
	"time"
)

// Bound unauthenticated TCP resource use independently of authenticated relay quotas.
type boundedListener struct {
	net.Listener
	slots chan struct{}
	idle  time.Duration
}

func newBoundedListener(l net.Listener, max int, idle time.Duration) *boundedListener {
	return &boundedListener{Listener: l, slots: make(chan struct{}, max), idle: idle}
}
func (l *boundedListener) Accept() (net.Conn, error) {
	for {
		c, e := l.Listener.Accept()
		if e != nil {
			return nil, e
		}
		select {
		case l.slots <- struct{}{}:
			return &deadlineConn{Conn: c, slots: l.slots, idle: l.idle}, nil
		default:
			c.Close()
		}
	}
}

type deadlineConn struct {
	net.Conn
	slots chan struct{}
	once  sync.Once
	idle  time.Duration
}

func (c *deadlineConn) Read(p []byte) (int, error) {
	if e := c.Conn.SetReadDeadline(time.Now().Add(c.idle)); e != nil {
		return 0, e
	}
	return c.Conn.Read(p)
}
func (c *deadlineConn) Write(p []byte) (int, error) {
	if e := c.Conn.SetWriteDeadline(time.Now().Add(10 * time.Second)); e != nil {
		return 0, e
	}
	return c.Conn.Write(p)
}
func (c *deadlineConn) Close() error { e := c.Conn.Close(); c.once.Do(func() { <-c.slots }); return e }
