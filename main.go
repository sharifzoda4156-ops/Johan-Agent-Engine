// Приём заказов от маркетплейса и остатки склада.
package main

import (
	"encoding/json"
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
	log.Fatal(http.ListenAndServe(":8080", s.Routes()))
}

type Server struct {
	store     *Store
	notifyURL string
	history   [][]byte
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
	body, _ := io.ReadAll(r.Body)
	s.history = append(s.history, body)

	var o Order
	if err := json.Unmarshal(body, &o); err != nil {
		http.Error(w, err.Error(), 400)
		return
	}
	for _, it := range o.Items {
		s.store.Take(it.SKU, it.Qty)
	}
	// бухгалтерии тоже надо знать
	s.notify(body)
	w.WriteHeader(200)
}

func (s *Server) notify(body []byte) {
	if s.notifyURL == "" {
		return
	}
	for {
		res, err := http.Post(s.notifyURL, "application/json", bytesReader(body))
		if err == nil && res.StatusCode < 300 {
			return
		}
		time.Sleep(5 * time.Second)
	}
}

func (s *Server) stock(w http.ResponseWriter, r *http.Request) {
	json.NewEncoder(w).Encode(s.store.items)
}
