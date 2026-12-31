package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func newServer(t *testing.T, notifyURL string) (*Server, string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "stock.json")
	if err := os.WriteFile(path, []byte(`{"CUP-01": 1000}`), 0644); err != nil {
		t.Fatal(err)
	}
	return &Server{store: load(t, path), notifyURL: notifyURL}, path
}

func load(t *testing.T, path string) *Store {
	t.Helper()
	s, err := LoadStore(path)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func send(s *Server, id string) int {
	body := fmt.Sprintf(`{"order_id":%q,"items":[{"sku":"CUP-01","qty":2}]}`, id)
	w := httptest.NewRecorder()
	s.Routes().ServeHTTP(w, httptest.NewRequest("POST", "/webhook/order", strings.NewReader(body)))
	return w.Code
}

func wantStock(t *testing.T, s *Store, want int) {
	t.Helper()
	if got := s.Stock()["CUP-01"]; got != want {
		t.Fatalf("CUP-01 = %d, want %d", got, want)
	}
}

func TestConcurrentOrdersWithRepeats(t *testing.T) {
	s, path := newServer(t, "")
	var wg sync.WaitGroup
	for i := 0; i < 90; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if code := send(s, fmt.Sprint("ord-", i%30)); code != 200 {
				t.Errorf("code %d", code)
			}
			s.Routes().ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/stock", nil))
		}()
	}
	wg.Wait()
	wantStock(t, s.store, 940)
	wantStock(t, load(t, path), 940)
}

func TestRepeatAfterRestart(t *testing.T) {
	s, path := newServer(t, "")
	send(s, "ord-1")
	s = &Server{store: load(t, path)}
	if code := send(s, "ord-1"); code != 200 {
		t.Fatalf("code %d", code)
	}
	wantStock(t, s.store, 998)
}

func TestAccountingDown(t *testing.T) {
	up := false
	got := 0
	acc := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !up {
			w.WriteHeader(502)
			return
		}
		got++
	}))
	defer acc.Close()

	s, path := newServer(t, acc.URL)
	start := time.Now()
	if code := send(s, "ord-1"); code != 200 || time.Since(start) > 2*time.Second {
		t.Fatalf("code %d in %v", code, time.Since(start))
	}
	if s.deliverPending() == "" {
		t.Fatal("expected an error while accounting is down")
	}

	// Очередь переживает перезапуск, заказ уходит один раз.
	up = true
	s = &Server{store: load(t, path), notifyURL: acc.URL}
	for i := 0; i < 2; i++ {
		if msg := s.deliverPending(); msg != "" {
			t.Fatal(msg)
		}
	}
	if got != 1 {
		t.Fatalf("accounting got %d requests, want 1", got)
	}
}

// Упали между записью orders.json и stock.json.
func TestCrashBeforeStockSaved(t *testing.T) {
	s, path := newServer(t, "")
	before, _ := os.ReadFile(path)
	// stock.json.tmp - каталог, поэтому запись остатков не проходит.
	if err := os.Mkdir(path+".tmp", 0755); err != nil {
		t.Fatal(err)
	}
	if code := send(s, "ord-1"); code != 200 {
		t.Fatalf("code %d", code)
	}
	if now, _ := os.ReadFile(path); string(now) != string(before) {
		t.Fatal("stock.json must not have changed in this scenario")
	}
	os.Remove(path + ".tmp")

	s = &Server{store: load(t, path)}
	wantStock(t, s.store, 998)
	send(s, "ord-1")
	wantStock(t, load(t, path), 998)
}

func TestNotSavedOrderIsNotAccepted(t *testing.T) {
	s, path := newServer(t, "")
	tmp := filepath.Join(filepath.Dir(path), "orders.json.tmp")
	if err := os.Mkdir(tmp, 0755); err != nil {
		t.Fatal(err)
	}
	if code := send(s, "ord-1"); code != 500 {
		t.Fatalf("code %d, want 500", code)
	}
	wantStock(t, s.store, 1000)
	os.Remove(tmp)
	if code := send(s, "ord-1"); code != 200 {
		t.Fatalf("code %d", code)
	}
	wantStock(t, load(t, path), 998)
}

// Остатки, поправленные руками при остановленном сервисе, не трогаем.
func TestManualStockEditIsKept(t *testing.T) {
	s, path := newServer(t, "")
	send(s, "ord-1")
	os.WriteFile(path, []byte(`{"CUP-01": 1000}`), 0644)
	wantStock(t, load(t, path), 1000)
}

func TestOrderWithoutID(t *testing.T) {
	s, _ := newServer(t, "")
	if code := send(s, ""); code != 400 {
		t.Fatalf("code %d, want 400", code)
	}
	wantStock(t, s.store, 1000)
}
