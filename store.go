package main

import (
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"maps"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"
)

// Сколько помним номера принятых заказов, чтобы узнавать повторы.
const keepOrders = 30 * 24 * time.Hour

// Store хранит остатки (stock.json) и принятые заказы (orders.json рядом).
type Store struct {
	path       string
	ordersPath string

	mu    sync.Mutex
	items map[string]int
	book  orderBook
}

type orderBook struct {
	Orders map[string]*orderRecord `json:"orders"`
	// Списание, которое уже записано здесь, но, возможно, еще не дошло
	// до stock.json. После сбоя LoadStore доводит его до конца.
	Change *stockChange `json:"change,omitempty"`
}

type orderRecord struct {
	At time.Time `json:"at"`
	// Тело вебхука, которое бухгалтерия еще не получила.
	Notify []byte `json:"notify,omitempty"`
}

type stockChange struct {
	Before map[string]int `json:"before"`
	After  map[string]int `json:"after"`
}

type pendingNotify struct {
	ID   string
	Body []byte
}

func LoadStore(path string) (*Store, error) {
	s := &Store{
		path:       path,
		ordersPath: filepath.Join(filepath.Dir(path), "orders.json"),
		items:      map[string]int{},
	}
	if err := readJSON(s.path, &s.items); err != nil {
		return nil, err
	}
	if err := readJSON(s.ordersPath, &s.book); err != nil {
		return nil, err
	}
	if s.items == nil {
		s.items = map[string]int{}
	}
	if s.book.Orders == nil {
		s.book.Orders = map[string]*orderRecord{}
	}
	if c := s.book.Change; c != nil {
		// Остатки прежние - значит, упали до записи stock.json.
		if s.matches(c.Before) {
			maps.Copy(s.items, c.After)
		}
		if err := s.flush(); err != nil {
			return nil, err
		}
	}
	return s, nil
}

// Accept списывает заказ ровно один раз. Для уже принятого номера возвращает
// false и ничего не меняет. Если вернулась ошибка, заказ не принят.
// notify - тело для бухгалтерии, nil - не отправлять.
func (s *Store) Accept(o Order, notify []byte) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if _, ok := s.book.Orders[o.ID]; ok {
		return false, nil
	}
	// Прошлое списание могло не дойти до stock.json (например, кончилось место).
	if err := s.flush(); err != nil {
		return false, err
	}

	old := maps.Clone(s.items)
	for _, it := range o.Items {
		s.Take(it.SKU, it.Qty)
	}
	change := &stockChange{Before: map[string]int{}, After: map[string]int{}}
	for _, it := range o.Items {
		change.Before[it.SKU] = old[it.SKU]
		change.After[it.SKU] = s.items[it.SKU]
	}

	now := time.Now()
	for id, rec := range s.book.Orders {
		if rec.Notify == nil && now.Sub(rec.At) > keepOrders {
			delete(s.book.Orders, id)
		}
	}
	s.book.Orders[o.ID] = &orderRecord{At: now, Notify: notify}
	s.book.Change = change
	if err := writeJSON(s.ordersPath, s.book); err != nil {
		s.items = old
		delete(s.book.Orders, o.ID)
		s.book.Change = nil
		return false, err
	}

	// С этого места заказ принят: даже если stock.json не записался,
	// списание сохранено в orders.json и будет доведено позже.
	if err := s.flush(); err != nil {
		log.Printf("stock not saved yet, will retry: %v", err)
	}
	return true, nil
}

// Take уменьшает остаток в памяти. Вызывать под s.mu.
func (s *Store) Take(sku string, qty int) {
	s.items[sku] -= qty
}

// Stock возвращает копию остатков.
func (s *Store) Stock() map[string]int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return maps.Clone(s.items)
}

// Pending возвращает неотправленные уведомления, старые первыми.
func (s *Store) Pending() []pendingNotify {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []pendingNotify
	for id, rec := range s.book.Orders {
		if rec.Notify != nil {
			out = append(out, pendingNotify{id, rec.Notify})
		}
	}
	sort.Slice(out, func(i, j int) bool {
		return s.book.Orders[out[i].ID].At.Before(s.book.Orders[out[j].ID].At)
	})
	return out
}

// Notified отмечает, что бухгалтерия получила заказ.
func (s *Store) Notified(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.book.Orders[id].Notify = nil
	return writeJSON(s.ordersPath, s.book)
}

// flush дописывает незавершенное списание в stock.json. Вызывать под s.mu.
func (s *Store) flush() error {
	c := s.book.Change
	if c == nil {
		return nil
	}
	if err := writeJSON(s.path, s.items); err != nil {
		return err
	}
	s.book.Change = nil
	if err := writeJSON(s.ordersPath, s.book); err != nil {
		s.book.Change = c
		return err
	}
	return nil
}

func (s *Store) matches(want map[string]int) bool {
	for sku, n := range want {
		if s.items[sku] != n {
			return false
		}
	}
	return true
}

func readJSON(path string, v any) error {
	data, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if err := json.Unmarshal(data, v); err != nil {
		return &fs.PathError{Op: "parse", Path: path, Err: err}
	}
	return nil
}

// writeJSON заменяет файл целиком: при сбое остается либо старый, либо новый.
func writeJSON(path string, v any) error {
	data, err := json.Marshal(v)
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0644)
	if err != nil {
		return err
	}
	_, err = f.Write(data)
	if err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	return os.Rename(tmp, path)
}
