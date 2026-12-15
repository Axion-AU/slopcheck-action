package main

import "testing"

func TestGreet(t *testing.T) {
	if got := Greet("world"); got != "hello world" {
		t.Fatalf("Greet(world) = %q", got)
	}
}

func TestAdd(t *testing.T) {
	if got := Add(2, 3); got != 5 {
		t.Fatalf("Add(2, 3) = %d", got)
	}
}
