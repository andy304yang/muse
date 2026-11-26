// Jerry private TURN transport. Pion TURN is MIT licensed; see go.mod/go.sum.
package main

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"flag"
	"io"
	"log"
	"net"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"

	"github.com/pion/logging"
	"github.com/pion/turn/v5"
	"golang.org/x/time/rate"
)

type config struct {
	PublicIP string            `json:"public_ip"`
	Realm    string            `json:"realm"`
	Users    map[string]string `json:"users"` // Base64 long-term authentication keys; never logged.
}

func allowPeer(_ net.Addr, ip net.IP) bool {
	v := ip.To4()
	return v != nil && ip.IsGlobalUnicast() && !ip.IsPrivate() && !ip.IsLoopback() && !ip.IsLinkLocalUnicast() && v[0] != 0 && v[0] < 224 && !(v[0] == 100 && v[1] >= 64 && v[1] <= 127)
}

type limiterConn struct {
	net.PacketConn
	local, shared *rate.Limiter
	once          sync.Once
	release       func()
}

func (c *limiterConn) allowed(n int) bool {
	return c.local.AllowN(time.Now(), n) && c.shared.AllowN(time.Now(), n)
}
func (c *limiterConn) ReadFrom(p []byte) (int, net.Addr, error) {
	for {
		n, a, e := c.PacketConn.ReadFrom(p)
		if e != nil || c.allowed(n) {
			return n, a, e
		}
	}
}
func (c *limiterConn) WriteTo(p []byte, a net.Addr) (int, error) {
	if !c.allowed(len(p)) {
		return len(p), nil
	} // UDP drops, never unbounded queues.
	return c.PacketConn.WriteTo(p, a)
}
func (c *limiterConn) Close() error { e := c.PacketConn.Close(); c.once.Do(c.release); return e }

type boundedRelay struct {
	*turn.RelayAddressGeneratorPortRange
	mu     sync.Mutex
	active int
	shared *rate.Limiter
}

func (g *boundedRelay) reserve() bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.active >= 4 {
		return false
	}
	g.active++
	return true
}
func (g *boundedRelay) release() { g.mu.Lock(); defer g.mu.Unlock(); g.active-- }
func (g *boundedRelay) AllocatePacketConn(c turn.AllocateListenerConfig) (net.PacketConn, net.Addr, error) {
	if c.RequestedPort != 0 && (c.RequestedPort < 49160 || c.RequestedPort > 49199) {
		return nil, nil, errors.New("relay port outside allowed range")
	}
	if !g.reserve() {
		return nil, nil, errors.New("allocation quota reached")
	}
	conn, a, e := g.RelayAddressGeneratorPortRange.AllocatePacketConn(c)
	if e != nil {
		g.release()
		return nil, nil, e
	}
	return &limiterConn{PacketConn: conn, local: rate.NewLimiter(128000, 128000), shared: g.shared, release: g.release}, a, nil
}
func (g *boundedRelay) AllocateListener(turn.AllocateListenerConfig) (net.Listener, net.Addr, error) {
	return nil, nil, errors.New("TCP relay disabled")
}
func (g *boundedRelay) AllocateConn(turn.AllocateConnConfig) (net.Conn, error) {
	return nil, errors.New("TCP relay disabled")
}

func main() {
	file := flag.String("config", "", "private config file")
	logFile := flag.String("log-file", "", "bounded startup/error log")
	flag.Parse()
	if *logFile != "" {
		if stat, err := os.Stat(*logFile); err == nil && stat.Size() > 10*1024*1024 {
			_ = os.Rename(*logFile, *logFile+".previous")
		}
		out, err := os.OpenFile(*logFile, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0600)
		if err != nil {
			log.Fatal("Cannot open service log")
		}
		defer out.Close()
		log.SetOutput(out)
	}
	b, e := os.ReadFile(*file)
	if e != nil {
		log.Fatal("Cannot read private configuration")
	}
	var c config
	if json.Unmarshal(b, &c) != nil || c.Realm == "" || len(c.Users) != 1 || net.ParseIP(c.PublicIP).To4() == nil {
		log.Fatal("Invalid private configuration")
	}
	keys := map[string][]byte{}
	for u, k := range c.Users {
		v, e := base64.StdEncoding.DecodeString(k)
		if e != nil || len(v) != 16 || u == "" {
			log.Fatal("Invalid authentication configuration")
		}
		keys[u] = v
	}
	udp, e := net.ListenPacket("udp4", "0.0.0.0:3478")
	if e != nil {
		log.Fatal(e)
	}
	tcp, e := net.Listen("tcp4", "0.0.0.0:3478")
	if e != nil {
		udp.Close()
		log.Fatal(e)
	}
	relay := &boundedRelay{RelayAddressGeneratorPortRange: &turn.RelayAddressGeneratorPortRange{RelayAddress: net.ParseIP(c.PublicIP), Address: "0.0.0.0", MinPort: 49160, MaxPort: 49199}, shared: rate.NewLimiter(256000, 256000)}
	logger := logging.NewDefaultLoggerFactory()
	logger.Writer = io.Discard // Reject floods without unbounded packet logs.
	server, e := turn.NewServer(turn.ServerConfig{Realm: c.Realm, LoggerFactory: logger,
		AuthHandler: func(r *turn.RequestAttributes) (string, []byte, bool) {
			k, ok := keys[r.Username]
			return r.Username, k, ok && r.Realm == c.Realm
		},
		PacketConnConfigs: []turn.PacketConnConfig{{PacketConn: udp, RelayAddressGenerator: relay, PermissionHandler: allowPeer}},
		ListenerConfigs:   []turn.ListenerConfig{{Listener: newBoundedListener(tcp, 32, 120*time.Second), RelayAddressGenerator: relay, PermissionHandler: allowPeer}},
	})
	if e != nil {
		log.Fatal(e)
	}
	log.Print("Jerry authenticated TURN ready; UDP/TCP3478, relay49160-49199, max4 allocations")
	s := make(chan os.Signal, 1)
	signal.Notify(s, os.Interrupt, syscall.SIGTERM)
	<-s
	server.Close()
}
