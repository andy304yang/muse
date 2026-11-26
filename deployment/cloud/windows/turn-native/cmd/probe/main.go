package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"github.com/pion/logging"
	"github.com/pion/turn/v5"
	"io"
	"net"
	"os"
	"time"
)

type creds struct {
	Username string `json:"username"`
	Password string `json:"password"`
	Realm    string `json:"realm"`
}
type allocation struct {
	client      *turn.Client
	conn, relay net.PacketConn
}

func (a *allocation) close() {
	if a.relay != nil {
		a.relay.Close()
	}
	a.client.Close()
	a.conn.Close()
}
func allocate(server string, c creds) (*allocation, error) {
	conn, e := net.ListenPacket("udp4", "0.0.0.0:0")
	if e != nil {
		return nil, e
	}
	l := logging.NewDefaultLoggerFactory()
	l.Writer = io.Discard
	cl, e := turn.NewClient(&turn.ClientConfig{STUNServerAddr: server, TURNServerAddr: server, Conn: conn, Username: c.Username, Password: c.Password, Realm: c.Realm, LoggerFactory: l})
	if e != nil {
		conn.Close()
		return nil, e
	}
	a := &allocation{client: cl, conn: conn}
	if e = cl.Listen(); e != nil {
		a.close()
		return nil, e
	}
	a.relay, e = cl.Allocate()
	if e != nil {
		a.close()
		return nil, e
	}
	return a, nil
}
func main() {
	file := flag.String("config", "", "private probe credentials")
	server := flag.String("server", "127.0.0.1:3478", "TURN server")
	data := flag.Bool("data", false, "Verify public UDP relay roundtrip")
	flag.Parse()
	b, e := os.ReadFile(*file)
	if e != nil {
		panic("probe credential file unavailable")
	}
	var c creds
	if json.Unmarshal(b, &c) != nil {
		panic("invalid probe config")
	}
	a, e := allocate(*server, c)
	if e != nil {
		panic(fmt.Sprintf("authenticated allocation failed: %v", e))
	}
	defer a.close()
	addr := a.relay.LocalAddr().(*net.UDPAddr)
	if addr.Port < 49160 || addr.Port > 49199 {
		panic("relay port outside range")
	}
	fmt.Println("authenticated_allocation=PASS")
	e = a.client.CreatePermission(&net.UDPAddr{IP: net.ParseIP("169.254.169.254"), Port: 80})
	if e == nil {
		panic("metadata peer was permitted")
	}
	fmt.Println("metadata_peer_denied=PASS")
	bad := c
	bad.Password = "deliberately-invalid-probe"
	if x, e := allocate(*server, bad); e == nil {
		x.close()
		panic("invalid password accepted")
	}
	fmt.Println("invalid_password_denied=PASS")
	var others []*allocation
	defer func() {
		for _, x := range others {
			x.close()
		}
	}()
	for i := 0; i < 3; i++ {
		x, e := allocate(*server, c)
		if e != nil {
			panic("expected allocation within quota failed")
		}
		others = append(others, x)
	}
	if x, e := allocate(*server, c); e == nil {
		x.close()
		panic("fifth allocation accepted")
	}
	fmt.Println("allocation_quota4=PASS")
	if *data {
		mapped, e := a.client.SendBindingRequest()
		if e != nil {
			panic(e)
		}
		if e = a.client.CreatePermission(mapped); e != nil {
			panic(e)
		}
		peer, e := net.ListenPacket("udp4", "0.0.0.0:0")
		if e != nil {
			panic(e)
		}
		defer peer.Close()
		payload := []byte("jerry-turn-migration-readonly-probe")
		peer.SetDeadline(time.Now().Add(12 * time.Second))
		a.relay.SetDeadline(time.Now().Add(12 * time.Second))
		if _, e = peer.WriteTo(payload, a.relay.LocalAddr()); e != nil {
			panic(e)
		}
		buf := make([]byte, 2048)
		n, from, e := a.relay.ReadFrom(buf)
		if e != nil {
			panic(e)
		}
		if string(buf[:n]) != string(payload) {
			panic("relay payload mismatch")
		}
		if _, e = a.relay.WriteTo(buf[:n], from); e != nil {
			panic(e)
		}
		n, _, e = peer.ReadFrom(buf)
		if e != nil {
			panic(e)
		}
		if string(buf[:n]) != string(payload) {
			panic("return payload mismatch")
		}
		fmt.Println("public_udp_roundtrip=PASS")
	}
}
