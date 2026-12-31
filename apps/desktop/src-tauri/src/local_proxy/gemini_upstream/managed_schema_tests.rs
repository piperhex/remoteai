use super::*;

fn declaration(parameter: Value) -> Value {
    json!({"name":"run","parametersJsonSchema":{"type":"object",
        "properties":{"value":parameter},"required":["value"]}})
}

fn accepts(checks: &Checks, value: Value) -> bool {
    checks.validate("run", &json!({"value":value})).is_ok()
}

#[test]
fn type_union_and_any_of_are_intersected_through_nested_alternatives() {
    let mut tool = declaration(json!({"type":["string","number"],"anyOf":[
        {"enum":["x",true]}, {"type":"null"}, {"type":"boolean"}
    ]}));
    let mut checks = Checks::default();
    checks.prepare(&mut tool).unwrap();
    let projected = &tool["parameters"]["properties"]["value"];
    assert_eq!(
        projected,
        &json!({"anyOf":[{"type":"string","enum":["x"]}]})
    );
    assert!(accepts(&checks, json!("x")));
    for invalid in [json!(true), json!("other"), json!(null), json!(4)] {
        assert!(!accepts(&checks, invalid));
    }

    let mut tool = declaration(json!({"type":"array","items":{
        "type":["number","string","null"],
        "anyOf":[{"type":["boolean","integer"]},{"type":"null"},{"const":"tag"}]
    }}));
    checks.prepare(&mut tool).unwrap();
    assert_eq!(
        tool["parameters"]["properties"]["value"]["items"]["anyOf"],
        json!([{"type":"integer"},{"type":"null"},{"type":"string","enum":["tag"]}])
    );
    assert!(accepts(&checks, json!([null, 7, "tag"])));
    assert!(!accepts(&checks, json!([true])));
    assert!(!accepts(&checks, json!([7.5])));
}

#[test]
fn constants_and_enums_never_accept_a_value_outside_the_intersection() {
    for (value, invalid) in [
        (json!("open"), json!("close")),
        (json!(7), json!(8)),
        (json!(true), json!(false)),
        (json!(null), json!("null")),
        (json!(2.5), json!(2)),
    ] {
        let mut tool = declaration(json!({"const":value, "enum":[value, invalid]}));
        let mut checks = Checks::default();
        checks.prepare(&mut tool).unwrap();
        assert!(accepts(&checks, value));
        assert!(!accepts(&checks, invalid));
        assert!(tool["parameters"]["properties"]["value"]
            .get("const")
            .is_none());
    }
    let mut number = json!({"type":"integer","const":7});
    adapt(&mut number).unwrap();
    assert_eq!(number, json!({"type":"integer","minimum":7,"maximum":7}));
    let mut bounded = json!({"const":7,"minimum":0,"maximum":10});
    adapt(&mut bounded).unwrap();
    assert_eq!(bounded, number);
    for invalid in [
        json!({"const":7,"minimum":8}),
        json!({"const":7,"exclusiveMaximum":7}),
        json!({"const":7,"multipleOf":2}),
        json!({"const":"open","enum":["close"]}),
        json!({"const":true,"type":"integer"}),
        json!({"type":["number","boolean"],"anyOf":[{"type":"string"}]}),
    ] {
        assert_eq!(
            Checks::default().prepare(&mut declaration(invalid)),
            Err(InvalidSchema::Empty)
        );
    }
}

#[test]
fn projected_disjoint_constants_do_not_rule_out_every_boolean() {
    let mut checks = Checks::default();
    let mut tool = declaration(json!({
        "oneOf":[{"const":false},{"const":true}], "not":{"const":false}
    }));
    checks.prepare(&mut tool).unwrap();
    let projected = &tool["parameters"]["properties"]["value"];
    assert!(jsonschema::is_valid(projected, &json!(true)));
    assert!(accepts(&checks, json!(true)));
    assert!(!accepts(&checks, json!(false)));
}

#[test]
fn uniqueness_is_checked_locally_for_arrays_of_objects_and_numbers() {
    let mut tool = declaration(json!({"type":"array","uniqueItems":true,"minItems":1}));
    let mut checks = Checks::default();
    checks.prepare(&mut tool).unwrap();
    assert!(accepts(&checks, json!([1,"1",{"a":2}])));
    assert!(!accepts(&checks, json!([1, 1.0])));
    assert!(!accepts(&checks, json!([{"a":2},{"a":2}])));
    assert!(!accepts(&checks, json!([])));
    assert!(checks.validate("different", &json!({"value":[]})).is_ok());
}

#[test]
fn external_references_fail_locally_instead_of_being_resolved() {
    let mut schema =
        declaration(json!({"uniqueItems":true, "$ref":"https://example.invalid/remote"}));
    assert_eq!(
        Checks::default().prepare(&mut schema),
        Err(InvalidSchema::Unsupported)
    );
}
