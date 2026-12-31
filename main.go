// Приём заказов от маркетплейса и остатки склада.
package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"time"
)

func main() {
	store, err := LoadStore("stock.json")
	if err != nil {
		log.Fatal(err)
	}
	s := &Server{store: store, notifyURL: os.Getenv("NOTIFY_URL")}
	go s.notifyLoop()
	srv := &http.Server{Addr: ":8080", Handler: s.Routes(), ReadTimeout: 30 * time.Second}
	log.Fatal(srv.ListenAndServe())
}

type Server struct {
	store     *Store
	notifyURL string
}

type Order struct {
	ID    string `json:"order_id"`
	Items []struct {
		SKU string `json:"sku"`
		Qty int    `json:"qty"`
	} `json:"items"`
}

func (s *Server) Routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/webhook/order", s.order)
	mux.HandleFunc("/stock", s.stock)
	return mux
}

func (s *Server) order(w http.ResponseWriter, r *http.Request) {
	body, err := io.ReadAll(r.Body)
	if err != nil {
		http.Error(w, err.Error(), 400)
		return
	}
	var o Order
	if err := json.Unmarshal(body, &o); err != nil {
		log.Printf("bad order: %v", err)
		http.Error(w, err.Error(), 400)
		return
	}
	if o.ID == "" {
		// Без номера не отличить повтор от нового заказа.
		log.Printf("order without order_id rejected: %.500q", body)
		http.Error(w, "order_id is required", 400)
		return
	}

	// бухгалтерии тоже надо знать, но ответ маркетплейсу ее не ждет:
	// отправкой занимается notifyLoop
	var notify []byte
	if s.notifyURL != "" {
		notify = body
	}
	accepted, err := s.store.Accept(o, notify)
	if err != nil {
		// Маркетплейс повторит вебхук, заказ не потеряется.
		log.Printf("order %s not saved: %v", o.ID, err)
		http.Error(w, "not saved", 500)
		return
	}
	if accepted {
		log.Printf("order %s accepted", o.ID)
	} else {
		log.Printf("order %s duplicate, ignored", o.ID)
	}
	w.WriteHeader(200)
}

var notifyClient = &http.Client{Timeout: 30 * time.Second}

func (s *Server) notifyLoop() {
	if s.notifyURL == "" {
		return
	}
	last := ""
	for {
		msg := s.deliverPending()
		// В лог пишем только перемены, чтобы ночь простоя не забила диск.
		if msg != last {
			if msg == "" {
				log.Print("notify: all delivered")
			} else {
				log.Printf("notify: %s, will retry", msg)
			}
			last = msg
		}
		time.Sleep(5 * time.Second)
	}
}

// deliverPending один раз пробует отправить все, что ждет отправки.
// Возвращает последнюю ошибку или пустую строку.
func (s *Server) deliverPending() string {
	failed := ""
	for _, p := range s.store.Pending() {
		err := s.notify(p.Body)
		if err == nil {
			err = s.store.Notified(p.ID)
		}
		if err != nil {
			// Идем дальше: один плохой заказ не должен держать остальные.
			failed = err.Error()
		}
	}
	return failed
}

func (s *Server) notify(body []byte) error {
	res, err := notifyClient.Post(s.notifyURL, "application/json", bytes.NewReader(body))
	if err != nil {
		return err
	}
	defer res.Body.Close()
	io.Copy(io.Discard, res.Body)
	if res.StatusCode >= 300 {
		return fmt.Errorf("accounting answered %s", res.Status)
	}
	return nil
}

func (s *Server) stock(w http.ResponseWriter, r *http.Request) {
	json.NewEncoder(w).Encode(s.store.Stock())
}
