// Local reviewer: read the trusted snarkjs verification key once, then verify
// newline-delimited public presentation envelopes from stdin. No RPC or wallet access.
package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"os"
	"strings"

	curve "github.com/consensys/gnark-crypto/ecc/bn254"
	"github.com/consensys/gnark-crypto/ecc/bn254/fp"
	"github.com/consensys/gnark-crypto/ecc/bn254/fr"
	g16 "github.com/consensys/gnark/backend/groth16/bn254"
	"github.com/consensys/gnark/logger"
)

const signalCount = 9

type envelope struct {
	A       []string
	B       [][]string
	C       []string
	Signals []string
}

type keyJSON struct {
	Protocol string
	Curve    string
	NPublic  int
	Alpha    []string   `json:"vk_alpha_1"`
	Beta     [][]string `json:"vk_beta_2"`
	Gamma    [][]string `json:"vk_gamma_2"`
	Delta    [][]string `json:"vk_delta_2"`
	IC       [][]string
}

func integer(s string, limit *big.Int) (*big.Int, error) {
	base := 10
	if strings.HasPrefix(s, "0x") {
		base = 16
		s = s[2:]
	}
	if len(s) == 0 || len(s) > 77 || strings.ContainsAny(s, "+-_") {
		return nil, errors.New("invalid field encoding")
	}
	n, ok := new(big.Int).SetString(s, base)
	if !ok || n.Sign() < 0 || n.Cmp(limit) >= 0 {
		return nil, errors.New("field element outside canonical range")
	}
	return n, nil
}

func parseG1(xy []string) (out curve.G1Affine, err error) {
	if len(xy) != 2 {
		return out, errors.New("expected affine G1 coordinates")
	}
	for i, f := range []*fp.Element{&out.X, &out.Y} {
		n, err := integer(xy[i], fp.Modulus())
		if err != nil {
			return out, err
		}
		f.SetBigInt(n)
	}
	return out, nil
}

func parseG2(xy [][]string, evmOrder bool) (out curve.G2Affine, err error) {
	if len(xy) != 2 || len(xy[0]) != 2 || len(xy[1]) != 2 {
		return out, errors.New("expected affine G2 coordinates")
	}
	fields := [][]*fp.Element{{&out.X.A0, &out.X.A1}, {&out.Y.A0, &out.Y.A1}}
	for i, row := range xy {
		for j, s := range row {
			n, err := integer(s, fp.Modulus())
			if err != nil {
				return out, err
			}
			column := j
			if evmOrder {
				column = 1 - j
			}
			fields[i][column].SetBigInt(n)
		}
	}
	return out, nil
}

func readKey(file string) (*g16.VerifyingKey, error) {
	b, err := os.ReadFile(file)
	if err != nil {
		return nil, err
	}
	var k keyJSON
	if err = json.Unmarshal(b, &k); err != nil {
		return nil, err
	}
	if k.Protocol != "groth16" || k.Curve != "bn128" || k.NPublic != signalCount || len(k.IC) != signalCount+1 {
		return nil, errors.New("expected the nine-input PrivateAdmission key")
	}
	g1 := func(s []string) (curve.G1Affine, error) {
		if len(s) != 3 || s[2] != "1" {
			return curve.G1Affine{}, errors.New("non-affine verification key")
		}
		point, err := parseG1(s[:2])
		if err != nil || !point.IsOnCurve() || !point.IsInSubGroup() {
			return point, errors.New("invalid verification key G1")
		}
		return point, nil
	}
	vk := new(g16.VerifyingKey)
	if vk.G1.Alpha, err = g1(k.Alpha); err != nil {
		return nil, err
	}
	for _, vals := range k.IC {
		p, err := g1(vals)
		if err != nil {
			return nil, err
		}
		vk.G1.K = append(vk.G1.K, p)
	}
	targets := []*curve.G2Affine{&vk.G2.Beta, &vk.G2.Gamma, &vk.G2.Delta}
	for i, vals := range [][][]string{k.Beta, k.Gamma, k.Delta} {
		if len(vals) != 3 || len(vals[2]) != 2 || vals[2][0] != "1" || vals[2][1] != "0" {
			return nil, errors.New("non-affine verification key G2")
		}
		p, err := parseG2(vals[:2], false)
		if err != nil || !p.IsOnCurve() || !p.IsInSubGroup() {
			return nil, errors.New("invalid verification key G2")
		}
		*targets[i] = p
	}
	return vk, vk.Precompute()
}

func verify(line []byte, vk *g16.VerifyingKey) bool {
	var input envelope
	if json.Unmarshal(line, &input) != nil || len(input.Signals) != signalCount {
		return false
	}
	var proof g16.Proof
	var err error
	if proof.Ar, err = parseG1(input.A); err != nil {
		return false
	}
	if proof.Bs, err = parseG2(input.B, true); err != nil {
		return false
	}
	if proof.Krs, err = parseG1(input.C); err != nil {
		return false
	}
	w := make(fr.Vector, signalCount)
	for i, s := range input.Signals {
		n, err := integer(s, fr.Modulus())
		if err != nil {
			return false
		}
		w[i].SetBigInt(n)
	}
	return g16.Verify(&proof, vk, w) == nil
}

func run() error {
	if len(os.Args) != 2 {
		return errors.New("usage: admission-verifier TRUSTED_VERIFICATION_KEY.json < public-envelopes.jsonl")
	}
	logger.Disable()
	vk, err := readKey(os.Args[1])
	if err != nil {
		return err
	}
	scanner := bufio.NewScanner(os.Stdin)
	for scanner.Scan() {
		if _, err := fmt.Fprintln(os.Stdout, verify(scanner.Bytes(), vk)); err != nil {
			return err
		}
	}
	return scanner.Err()
}
func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
