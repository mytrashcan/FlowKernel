package main

import (
	"fmt"
	"os"
	"runtime"
	"time"
)

func run(args []string) int {
	if len(args) != 1 {
		return 2
	}
	switch args[0] {
	case "inventory":
		fmt.Printf("OS=%s ARCH=%s CPU=%d Go=%s\n", runtime.GOOS, runtime.GOARCH, runtime.NumCPU(), runtime.Version())
		return 0
	case "success":
		fmt.Println("Processed 3 records")
		return 0
	case "failure":
		fmt.Println("Record 2 has no identifier")
		return 1
	case "slow":
		time.Sleep(5 * time.Second)
		fmt.Println("Finished after 5 seconds")
		return 0
	default:
		return 2
	}
}

func main() {
	if len(os.Args) > 1 && (os.Args[1] == "doctor" || os.Args[1] == "prepare" || os.Args[1] == "benchmark" || os.Args[1] == "cache") {
		if err := environmentCommand(os.Args[1:], os.Stdout); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) > 1 && (os.Args[1] == "cert" || os.Args[1] == "registry") {
		command := certificateCommand
		if os.Args[1] == "registry" {
			command = registryCommand
		}
		if err := command(os.Args[2:]); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) == 3 && os.Args[1] == "serve" {
		if err := agent(os.Args[2]); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	os.Exit(run(os.Args[1:]))
}
