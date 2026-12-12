// This file is a go test -overlay for the admin's chattraffic test package.
// Its listeners are published exclusively to loopback in a disposable Docker namespace.
package chattraffic

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"math/big"
	"net"
	"os"
	"sync/atomic"
	"testing"
	"time"

	"github.com/piperhex/remoteai-admin/internal/mediarelay"
	"github.com/piperhex/remoteai-admin/internal/relaywrite"
)

func localCertificate(t *testing.T) string {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	template := &x509.Certificate{SerialNumber: big.NewInt(1),
		NotBefore: time.Now().Add(-time.Minute), NotAfter: time.Now().Add(time.Hour),
		IPAddresses: []net.IP{net.ParseIP("127.0.0.1")}, KeyUsage: x509.KeyUsageDigitalSignature,
		ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
	der, err := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	private, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	for path, block := range map[string]pem.Block{
		"/tmp/local.crt": {Type: "CERTIFICATE", Bytes: der},
		"/tmp/local.key": {Type: "PRIVATE KEY", Bytes: private},
	} {
		if err := os.WriteFile(path, pem.EncodeToMemory(&block), 0600); err != nil {
			t.Fatal(err)
		}
	}
	return base64.StdEncoding.EncodeToString(der)
}

type wireUsage struct {
	sent, uncertain, skipped atomic.Int64
}

func (usage *wireUsage) count(write func() error, size int) error {
	err := write()
	switch {
	case err == nil:
		usage.sent.Add(int64(size))
	case relaywrite.IsNotAttempted(err):
		usage.skipped.Add(int64(size))
	default:
		usage.uncertain.Add(int64(size))
	}
	return err
}

func verifyTraffic(t *testing.T, meter *Meter, owner string, counters ...*wireUsage) {
	t.Helper()
	waitAccountingIdle(t, meter)
	if err := meter.Close(); err != nil {
		t.Fatal(err)
	}
	var written, uncertain int64
	for i, counter := range counters {
		t.Logf("meter %d written=%d skipped=%d uncertain=%d",
			i, counter.sent.Load(), counter.skipped.Load(), counter.uncertain.Load())
		written += counter.sent.Load()
		uncertain += counter.uncertain.Load()
	}
	var grants []budget
	if err := meter.db.Table("chat_relay_budgets").Where("user_id=? AND NOT closed", owner).
		Find(&grants).Error; err != nil {
		t.Fatal(err)
	}
	usage, err := ReadUsage(meter.db, owner, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	var pending, spent int64
	for _, grant := range grants {
		for field, total := range map[string]*int64{"spent": &spent, "pending": &pending} {
			n, err := meter.redis.HGet(t.Context(), budgetKey(grant), field).Int64()
			if err != nil {
				t.Fatal(err)
			}
			*total += n
		}
	}
	t.Logf("closed=%d spent=%d pending=%d", usage.MonthUsedBytes, spent, pending)
	if written == 0 || usage.MonthUsedBytes+spent != written || pending != uncertain {
		t.Error("wire counters disagree with settled or outstanding tickets")
	}
	recoverTrafficBudgets(t, meter, owner)
	assertUsage(t, meter.db, owner, written+uncertain)
	t.Logf("verified metered bytes=%d", written+uncertain)
}

func TestDesktopTransportFixture(t *testing.T) {
	if os.Getenv("RTC_ISOLATED_TEST") != "1" {
		t.Skip()
	}
	db, owner := trafficFixture(t)
	meter := trafficMeter(t, db, owner)
	var single, burst wireUsage
	ca := localCertificate(t)
	config := mediarelay.Config{
		Secret: os.Getenv("DESKTOP_TURN_SECRET"), Realm: "rtc.test",
		Backend: "127.0.0.1:3478", Listen: ":33479", TLSListen: ":33480",
		TLSCert: "/tmp/local.crt", TLSKey: "/tmp/local.key",
	}
	proxy, err := mediarelay.StartBatched(config,
		func(ctx context.Context, user string, sizes []int, write func(int) error) error {
			return meter.TransmitMedia(ctx, user, sizes, func(i int) error {
				return burst.count(func() error { return write(i) }, sizes[i])
			})
		})
	if err != nil {
		t.Fatal(err)
	}
	defer proxy.Close()
	baseline, err := mediarelay.Start(mediarelay.Config{Secret: config.Secret, Realm: config.Realm,
		Backend: config.Backend, Listen: ":33481", TLSListen: ":33482", TLSCert: config.TLSCert, TLSKey: config.TLSKey},
		func(ctx context.Context, user string, size int, write func() error) error {
			return meter.Transmit(ctx, user, size, func() error { return single.count(write, size) })
		})
	if err != nil {
		t.Fatal(err)
	}
	defer baseline.Close()
	credentials := mediarelay.Issue(config.Secret, owner, time.Now().Add(8*time.Minute))
	fixture, err := json.Marshal(map[string]any{"ice": credentials, "ca": ca})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile("/fixture/ready.json", fixture, 0600); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(8 * time.Minute)
	for time.Now().Before(deadline) {
		if _, err := os.Stat("/fixture/finished"); err == nil {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	proxy.Close()
	baseline.Close()
	verifyTraffic(t, meter, owner, &single, &burst)
}
