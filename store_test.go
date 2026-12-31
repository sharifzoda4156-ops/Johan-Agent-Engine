package main

import (
	"path/filepath"
	"testing"
)

func TestTake(t *testing.T) {
	s, err := LoadStore(filepath.Join(t.TempDir(), "s.json"))
	if err != nil {
		t.Fatal(err)
	}
	s.items["A-1"] = 5
	s.Take("A-1", 2)
	if s.items["A-1"] != 3 {
		t.Fatalf("got %d", s.items["A-1"])
	}
}
