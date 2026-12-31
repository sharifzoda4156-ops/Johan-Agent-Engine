package main

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
)

type Store struct {
	path  string
	items map[string]int
}

func LoadStore(path string) (*Store, error) {
	s := &Store{path: path, items: map[string]int{}}
	data, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		return s, nil
	}
	if err != nil {
		return nil, err
	}
	return s, json.Unmarshal(data, &s.items)
}

func (s *Store) Take(sku string, qty int) {
	s.items[sku] = s.items[sku] - qty
	s.save()
}

func (s *Store) save() {
	data, _ := json.Marshal(s.items)
	os.WriteFile(s.path, data, 0644)
}

func bytesReader(b []byte) io.Reader { return bytes.NewReader(b) }
